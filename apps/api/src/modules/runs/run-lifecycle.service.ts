import {
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { newId } from '../../common/persistence/identifiers.js';
import { serializeJsonColumn } from '../../common/persistence/row-mapping.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  ModelAdapterError,
  RequestAbortedError,
  redactSecrets,
} from '../../model-adapters/errors/index.js';
import { type RunResponseDto, mapRunRowToResponse } from './dto/index.js';
import { RunEventsService } from './run-events.service.js';
import type { RunEventType } from './run-events.types.js';
import {
  type RunInput,
  type RunRow,
  type RunStatus,
  type RunTarget,
  assertValidRunTransition,
  isTerminalRunStatus,
} from './runs.types.js';

/** Optional field updates applied alongside a validated status transition. */
export interface RunTransitionPatch {
  readonly startedAt?: string | null;
  readonly endedAt?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly chatId?: string | null;
}

/** Parameters required to persist a new run row. */
export interface CreateRunRowParams {
  readonly target: RunTarget;
  readonly projectId?: string | null;
  readonly chatId?: string | null;
  readonly input: RunInput;
}

/** Returns `true` when `error` represents a cooperative cancellation or abort. */
export function isAbortLikeRunError(error: unknown): boolean {
  if (error instanceof RequestAbortedError) {
    return true;
  }
  if (error instanceof ModelAdapterError && error.code === 'REQUEST_ABORTED') {
    return true;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  return false;
}

/**
 * Extracts a safe domain error code and redacted human-readable message from an
 * execution failure so internal stack traces and secrets are never persisted in
 * `runs.error_message`.
 */
export function extractSafeRunFailure(error: unknown): {
  errorCode: string;
  errorMessage: string;
} {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (response && typeof response === 'object') {
      const record = response as Record<string, unknown>;
      const code =
        typeof record.code === 'string' && record.code.length > 0
          ? record.code
          : `HTTP_${error.getStatus()}`;
      const rawMessage =
        typeof record.message === 'string'
          ? record.message
          : Array.isArray(record.message)
            ? record.message.join('; ')
            : error.message;
      return {
        errorCode: code,
        errorMessage: redactSecrets(rawMessage),
      };
    }
    return {
      errorCode: `HTTP_${error.getStatus()}`,
      errorMessage: redactSecrets(error.message),
    };
  }

  if (error instanceof ModelAdapterError) {
    return {
      errorCode: error.code,
      errorMessage: redactSecrets(error.message),
    };
  }

  return {
    errorCode: 'RUN_EXECUTION_FAILED',
    errorMessage: 'Run execution failed unexpectedly',
  };
}

/**
 * Low-level persistence and status-machine owner for `runs` rows.
 *
 * Shared by both `RunsService` (detached `POST /runs`) and
 * `InferenceService` (request-bound `POST /chats/:chatId/completions` and
 * `POST /chats/:chatId/compact`) without introducing a circular module
 * dependency between `RunsModule` and `InferenceModule`.
 */
@Injectable()
export class RunLifecycleService {
  private readonly logger = new Logger(RunLifecycleService.name);
  private readonly events: RunEventsService;

  constructor(
    private readonly db: DatabaseService,
    @Optional() runEvents?: RunEventsService,
  ) {
    this.events = runEvents ?? new RunEventsService(db);
  }

  /**
   * Inserts a new run row in `queued` state.
   */
  createQueued(params: CreateRunRowParams): RunResponseDto {
    const id = newId();
    const now = nowIso();
    const projectId = params.projectId ?? null;
    const chatId = params.chatId ?? null;
    const inputPayload: RunInput = {
      instruction: params.input.instruction,
      ...(params.input.operation !== undefined
        ? { operation: params.input.operation }
        : {}),
    };

    this.db.run(
      `INSERT INTO runs (
         id, target_type, target_id, project_id, chat_id,
         status, input, started_at, ended_at, error_code, error_message,
         created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, 'queued', ?, NULL, NULL, NULL, NULL, ?, ?)`,
      [
        id,
        params.target.type,
        params.target.id,
        projectId,
        chatId,
        serializeJsonColumn(inputPayload),
        now,
        now,
      ],
    );

    return mapRunRowToResponse(this.getRowOrThrow(id));
  }

  /**
   * Opens a new run for immediate in-process execution (`queued -> running`),
   * obeying the status machine while setting `startedAt` atomically.
   *
   * The `run.started` event is appended *after* the transaction commits so an
   * event-log write failure can never roll back the run creation (#249, #485).
   */
  openRunning(params: CreateRunRowParams): RunResponseDto {
    const running = this.db.transaction(() => {
      const queued = this.createQueued(params);
      return this.performTransition(queued.id, 'running', {
        startedAt: queued.createdAt,
      });
    });

    this.emitLifecycleEvent(running);
    return running;
  }

  /**
   * Transitions a run to a new status after validating the transition against
   * the run status machine.
   *
   * Emits the corresponding lifecycle event (`run.started`, `run.completed`,
   * `run.failed`, or `run.cancelled`) *after* the transaction commits so an
   * event write failure can never roll back the status transition.
   *
   * @throws NotFoundException (`RUN_NOT_FOUND`) when the run does not exist.
   * @throws ConflictException (`INVALID_RUN_TRANSITION`) when the transition is disallowed.
   */
  transitionStatus(
    runId: string,
    to: RunStatus,
    patch: RunTransitionPatch = {},
  ): RunResponseDto {
    const updated = this.db.transaction(() =>
      this.performTransition(runId, to, patch),
    );
    this.emitLifecycleEvent(updated);
    return updated;
  }

  private performTransition(
    runId: string,
    to: RunStatus,
    patch: RunTransitionPatch = {},
  ): RunResponseDto {
    const current = this.getRowOrThrow(runId);
    assertValidRunTransition(runId, current.status, to);

    const now = nowIso();
    const startedAt =
      patch.startedAt !== undefined ? patch.startedAt : current.started_at;
    const endedAt =
      patch.endedAt !== undefined ? patch.endedAt : current.ended_at;
    const errorCode =
      patch.errorCode !== undefined ? patch.errorCode : current.error_code;
    const errorMessage =
      patch.errorMessage !== undefined
        ? patch.errorMessage
        : current.error_message;
    const chatId = patch.chatId !== undefined ? patch.chatId : current.chat_id;

    const result = this.db.run(
      `UPDATE runs
       SET status = ?,
           started_at = ?,
           ended_at = ?,
           error_code = ?,
           error_message = ?,
           chat_id = ?,
           updated_at = ?
       WHERE id = ? AND status = ?`,
      [
        to,
        startedAt,
        endedAt,
        errorCode,
        errorMessage,
        chatId,
        now,
        runId,
        current.status,
      ],
    );

    if (result.changes !== 1) {
      const latest = this.getRowOrThrow(runId);
      assertValidRunTransition(runId, latest.status, to);
    }

    return mapRunRowToResponse(this.getRowOrThrow(runId));
  }

  private emitLifecycleEvent(run: RunResponseDto): void {
    let type: RunEventType | null = null;
    let payload: Record<string, unknown> = {};

    switch (run.status) {
      case 'running':
        type = 'run.started';
        payload = {
          targetType: run.target.type,
          targetId: run.target.id,
          chatId: run.chatId,
          projectId: run.projectId,
          ...(run.input.operation !== undefined
            ? { operation: run.input.operation }
            : {}),
        };
        break;
      case 'succeeded':
        type = 'run.completed';
        payload = {
          chatId: run.chatId,
          startedAt: run.startedAt,
          endedAt: run.endedAt,
        };
        break;
      case 'failed':
        type = 'run.failed';
        payload = {
          chatId: run.chatId,
          errorCode: run.errorCode,
          errorMessage: run.errorMessage,
          startedAt: run.startedAt,
          endedAt: run.endedAt,
        };
        break;
      case 'cancelled':
        type = 'run.cancelled';
        payload = {
          chatId: run.chatId,
          startedAt: run.startedAt,
          endedAt: run.endedAt,
        };
        break;
      default:
        return;
    }

    try {
      this.events.append(run.id, type, payload);
    } catch (error) {
      this.logger.warn(
        `Non-fatal failure emitting lifecycle event "${type}" for run ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Transitions an active run to `succeeded`. Safe no-op if already terminal.
   */
  completeRun(runId: string, patch?: { readonly chatId?: string }): void {
    this.safeTransition(runId, 'succeeded', {
      endedAt: nowIso(),
      ...(patch?.chatId ? { chatId: patch.chatId } : {}),
    });
  }

  /**
   * Transitions an active run to `failed` with a sanitized error code and
   * message derived from `error`. Safe no-op if already terminal.
   */
  failRun(runId: string, error: unknown): void {
    const { errorCode, errorMessage } = extractSafeRunFailure(error);
    this.failRunWithCode(runId, errorCode, errorMessage);
  }

  /**
   * Transitions an active run to `failed` with an explicit normalized code and
   * redacted message (for example from a streaming `StreamErrorPayload`).
   */
  failRunWithCode(
    runId: string,
    errorCode: string,
    errorMessage: string,
  ): void {
    this.safeTransition(runId, 'failed', {
      endedAt: nowIso(),
      errorCode,
      errorMessage: redactSecrets(errorMessage),
    });
  }

  /**
   * Transitions an active run to `cancelled` (walking `running -> cancelling ->
   * cancelled` when needed so the status machine is respected). Safe no-op if
   * already terminal.
   */
  cancelRun(runId: string, patch?: { readonly chatId?: string }): void {
    try {
      const latest = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [
        runId,
      ]);
      if (!latest || isTerminalRunStatus(latest.status)) {
        return;
      }

      if (latest.status === 'running') {
        this.transitionStatus(runId, 'cancelling');
      }

      this.transitionStatus(runId, 'cancelled', {
        endedAt: nowIso(),
        errorCode: null,
        errorMessage: null,
        ...(patch?.chatId ? { chatId: patch.chatId } : {}),
      });
    } catch (error) {
      this.logger.debug?.(
        `Skipped cancelling run ${runId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Reads a run row or throws `404 RUN_NOT_FOUND`. */
  getRowOrThrow(runId: string): RunRow {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [runId]);
    if (!row) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: `Run with ID "${runId}" not found`,
      });
    }
    return row;
  }

  private safeTransition(
    runId: string,
    to: RunStatus,
    patch: RunTransitionPatch,
  ): void {
    try {
      const latest = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [
        runId,
      ]);
      if (
        !latest ||
        isTerminalRunStatus(latest.status) ||
        latest.status === to
      ) {
        return;
      }
      this.transitionStatus(runId, to, patch);
    } catch (error) {
      this.logger.debug?.(
        `Skipped finalizing run ${runId} -> ${to}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
