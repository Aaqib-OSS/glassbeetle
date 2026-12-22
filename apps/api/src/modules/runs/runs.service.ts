import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  createPaginatedResponse,
  type PaginatedResponse,
} from '../../common/pagination/paginated-response.dto.js';
import { buildPaginationSqlFragment } from '../../common/pagination/sql-query-builder.js';
import { newId } from '../../common/persistence/identifiers.js';
import { serializeJsonColumn } from '../../common/persistence/row-mapping.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  ModelAdapterError,
  RequestAbortedError,
  redactSecrets,
} from '../../model-adapters/errors/index.js';
import type { ChatRow } from '../chats/dto/chat.mapper.js';
import {
  type CreateRunDto,
  type ListRunsQueryDto,
  type RunResponseDto,
  mapRunRowToResponse,
} from './dto/index.js';
import { RUN_EXECUTOR, type RunExecutor } from './run-executor.interface.js';
import {
  ACTIVE_RUN_STATUSES,
  type RunRow,
  type RunStatus,
  assertValidRunTransition,
  isTerminalRunStatus,
} from './runs.types.js';

/**
 * Whitelist of allowed sort columns for `GET /api/v1/runs`.
 */
export const ALLOWED_RUN_SORT_COLUMNS: Readonly<Record<string, string>> = {
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  status: 'status',
  id: 'id',
};

/** Optional field updates applied alongside a validated status transition. */
export interface RunTransitionPatch {
  readonly startedAt?: string | null;
  readonly endedAt?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly chatId?: string | null;
}

/** Internal tracking record for a scheduled or in-flight run. */
export interface ActiveRunHandle {
  readonly controller: AbortController;
  timer?: NodeJS.Timeout;
  promise?: Promise<void>;
}

const INTERRUPTED_STARTUP_REASON = {
  errorCode: 'PROCESS_INTERRUPTED',
  errorMessage:
    'Run was interrupted because the API process exited before completion',
} as const;

const SHUTDOWN_REASON = {
  errorCode: 'PROCESS_SHUTDOWN',
  errorMessage: 'Run was interrupted because the API process shut down',
} as const;

function isAbortLikeError(error: unknown): boolean {
  if (error instanceof RequestAbortedError) {
    return true;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  return false;
}

function extractSafeFailure(error: unknown): {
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
 * Owns the `runs` table, status-machine enforcement, and background execution
 * lifecycle.
 *
 * ## Status Machine
 * ```
 *   queued ──► running ──► succeeded
 *     │          │      ──► failed
 *     │          ▼
 *     │      cancelling ──► cancelled
 *     │          │      ──► failed
 *     ▼          │
 *   cancelled ◄──┘ (when cancelled before execution starts)
 *     │
 *   (queued ──► failed on process interruption before start)
 * ```
 *
 * Every status mutation goes through {@link transitionStatus}, which enforces
 * {@link assertValidRunTransition} and performs an atomic conditional update so
 * callers cannot bypass the state machine.
 *
 * ## Execution & Concurrency Model
 * SQLite (`better-sqlite3`) is synchronous in this process, so "async" here
 * means `POST /runs` returns `202 Accepted` without waiting for execution to
 * complete — **not** that work is dispatched to a worker thread or an external
 * message queue. Execution is scheduled on the Node event loop via an unref'd
 * timer after the `queued` row is committed, and the actual provider I/O runs
 * asynchronously while SQLite reads/writes remain synchronous on the main
 * thread.
 *
 * ## Crash Recovery & Shutdown
 * - {@link onApplicationBootstrap} sweeps any rows still in `queued`,
 *   `running`, or `cancelling` left behind by a killed process and marks them
 *   `failed` with `PROCESS_INTERRUPTED`, so no row stays stuck in `running`
 *   after a crash.
 * - {@link onModuleDestroy} clears pending timers, aborts every in-flight
 *   `AbortController`, marks remaining non-terminal rows `failed` with
 *   `PROCESS_SHUTDOWN`, and waits for in-flight promises to settle.
 */
@Injectable()
export class RunsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RunsService.name);
  private readonly activeRuns = new Map<string, ActiveRunHandle>();
  private isShuttingDown = false;

  constructor(
    private readonly db: DatabaseService,
    @Inject(RUN_EXECUTOR) private readonly executor: RunExecutor,
  ) {}

  /**
   * Recovers any runs left in a non-terminal state by an earlier process exit.
   */
  onApplicationBootstrap(): void {
    const recovered = this.recoverInterruptedRuns(INTERRUPTED_STARTUP_REASON);
    if (recovered > 0) {
      this.logger.warn(
        `Recovered ${recovered} interrupted run(s) left in an active state from a previous process`,
      );
    }
  }

  /**
   * Aborts in-flight runs and marks active rows failed on graceful shutdown.
   */
  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;

    const pendingPromises: Promise<void>[] = [];
    for (const handle of this.activeRuns.values()) {
      if (handle.timer) {
        clearTimeout(handle.timer);
        handle.timer = undefined;
      }
      handle.controller.abort();
      if (handle.promise) {
        pendingPromises.push(handle.promise);
      }
    }

    try {
      this.recoverInterruptedRuns(SHUTDOWN_REASON);
    } catch (error) {
      this.logger.warn(
        `Could not mark in-flight runs failed during shutdown: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (pendingPromises.length > 0) {
      await Promise.allSettled(pendingPromises);
    }

    this.activeRuns.clear();
  }

  /**
   * Marks all non-terminal runs (`queued`, `running`, `cancelling`) as `failed`
   * with the given error code and message.
   *
   * Called on startup recovery and during graceful shutdown.
   */
  recoverInterruptedRuns(
    reason: {
      readonly errorCode: string;
      readonly errorMessage: string;
    } = INTERRUPTED_STARTUP_REASON,
  ): number {
    const placeholders = ACTIVE_RUN_STATUSES.map(() => '?').join(', ');
    const rows = this.db.all<Pick<RunRow, 'id' | 'status'>>(
      `SELECT id, status FROM runs WHERE status IN (${placeholders})`,
      [...ACTIVE_RUN_STATUSES],
    );

    if (rows.length === 0) {
      return 0;
    }

    const now = nowIso();
    let updated = 0;

    for (const row of rows) {
      try {
        this.transitionStatus(row.id, 'failed', {
          endedAt: now,
          errorCode: reason.errorCode,
          errorMessage: reason.errorMessage,
        });
        updated += 1;
      } catch (error) {
        this.logger.debug?.(
          `Skipped recovery transition for run ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return updated;
  }

  /**
   * Creates a persisted run in `queued` state and schedules background
   * execution after the caller receives `202 Accepted`.
   */
  async create(dto: CreateRunDto): Promise<RunResponseDto> {
    if (this.isShuttingDown) {
      throw new ServiceUnavailableException({
        code: 'SHUTTING_DOWN',
        message: 'Cannot create a new run while the API is shutting down',
      });
    }

    this.validateReferences(dto);

    const id = newId();
    const now = nowIso();
    const projectId = dto.projectId ?? null;
    const chatId = dto.chatId ?? null;
    const serializedInput = serializeJsonColumn({
      instruction: dto.input.instruction,
    });

    this.db.run(
      `INSERT INTO runs (
         id, target_type, target_id, project_id, chat_id,
         status, input, started_at, ended_at, error_code, error_message,
         created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, 'queued', ?, NULL, NULL, NULL, NULL, ?, ?)`,
      [
        id,
        dto.target.type,
        dto.target.id,
        projectId,
        chatId,
        serializedInput,
        now,
        now,
      ],
    );

    const created = this.getRowOrThrow(id);
    this.scheduleExecution(id);

    return mapRunRowToResponse(created);
  }

  /**
   * Lists runs with standard offset/limit pagination, whitelisted sorting, and
   * filters for `status`, `targetType`, `targetId`, `projectId`, and `chatId`.
   */
  async findAll(
    query: ListRunsQueryDto,
  ): Promise<PaginatedResponse<RunResponseDto>> {
    const sqlFragment = buildPaginationSqlFragment({
      query,
      allowedSortColumns: ALLOWED_RUN_SORT_COLUMNS,
      defaultSortKey: 'createdAt',
      defaultOrder: 'desc',
    });

    const conditions: string[] = [];
    const filterParams: unknown[] = [];

    if (query.status !== undefined) {
      conditions.push('status = ?');
      filterParams.push(query.status);
    }

    if (query.targetType !== undefined) {
      conditions.push('target_type = ?');
      filterParams.push(query.targetType);
    }

    if (query.targetId !== undefined) {
      conditions.push('target_id = ?');
      filterParams.push(query.targetId);
    }

    if (query.projectId !== undefined) {
      if (query.projectId === 'null') {
        conditions.push('project_id IS NULL');
      } else {
        conditions.push('project_id = ?');
        filterParams.push(query.projectId);
      }
    }

    if (query.chatId !== undefined) {
      if (query.chatId === 'null') {
        conditions.push('chat_id IS NULL');
      } else {
        conditions.push('chat_id = ?');
        filterParams.push(query.chatId);
      }
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const totalRow = this.db.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM runs ${whereClause}`,
      filterParams,
    );
    const total = totalRow?.total ?? 0;

    const rows = this.db.all<RunRow>(
      `SELECT * FROM runs ${whereClause} ${sqlFragment.clauseSql}`,
      [...filterParams, ...sqlFragment.params],
    );

    return createPaginatedResponse(
      rows.map(mapRunRowToResponse),
      total,
      query.limit,
      query.offset,
    );
  }

  /**
   * Retrieves a single persisted run by ID.
   */
  async findOne(runId: string): Promise<RunResponseDto> {
    return mapRunRowToResponse(this.getRowOrThrow(runId));
  }

  /**
   * Requests cancellation of a run.
   *
   * Idempotent: cancelling a finished run (`succeeded`, `failed`, `cancelled`)
   * is a no-op returning the current state. Cancelling a `queued` run moves it
   * directly to `cancelled`; cancelling a `running` run moves it to
   * `cancelling` and aborts its in-flight `AbortController`.
   */
  async cancel(runId: string): Promise<RunResponseDto> {
    const row = this.getRowOrThrow(runId);

    if (isTerminalRunStatus(row.status)) {
      return mapRunRowToResponse(row);
    }

    const handle = this.activeRuns.get(runId);

    if (row.status === 'queued') {
      if (handle?.timer) {
        clearTimeout(handle.timer);
        handle.timer = undefined;
      }
      handle?.controller.abort();
      this.activeRuns.delete(runId);

      return this.transitionStatus(runId, 'cancelled', {
        endedAt: nowIso(),
      });
    }

    if (row.status === 'running') {
      const updated = this.transitionStatus(runId, 'cancelling');
      handle?.controller.abort();
      return updated;
    }

    // Already `cancelling`: idempotent, ensure abort signal is triggered.
    handle?.controller.abort();
    return mapRunRowToResponse(row);
  }

  /**
   * Deletes a finished run record.
   *
   * Refuses active runs (`queued`, `running`, `cancelling`) with `409 Conflict`
   * (`RUN_STILL_ACTIVE`) — callers must cancel the run first.
   */
  async remove(runId: string): Promise<void> {
    const row = this.getRowOrThrow(runId);

    if (!isTerminalRunStatus(row.status)) {
      throw new ConflictException({
        code: 'RUN_STILL_ACTIVE',
        message: `Run "${runId}" is currently "${row.status}"; cancel it before deleting`,
      });
    }

    this.db.run('DELETE FROM runs WHERE id = ?', [runId]);
  }

  /**
   * Transitions a run to a new status after validating the transition against
   * the run status machine.
   *
   * @throws NotFoundException (`RUN_NOT_FOUND`) when the run does not exist.
   * @throws ConflictException (`INVALID_RUN_TRANSITION`) when the transition is disallowed.
   */
  transitionStatus(
    runId: string,
    to: RunStatus,
    patch: RunTransitionPatch = {},
  ): RunResponseDto {
    const updatedRow = this.db.transaction(() => {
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
      const chatId =
        patch.chatId !== undefined ? patch.chatId : current.chat_id;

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

      return this.getRowOrThrow(runId);
    });

    return mapRunRowToResponse(updatedRow);
  }

  private getRowOrThrow(runId: string): RunRow {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [runId]);
    if (!row) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: `Run with ID "${runId}" not found`,
      });
    }
    return row;
  }

  private validateReferences(dto: CreateRunDto): void {
    if (dto.target.type === 'agent') {
      const agent = this.db.get<{ id: string }>(
        'SELECT id FROM agents WHERE id = ?',
        [dto.target.id],
      );
      if (!agent) {
        throw new UnprocessableEntityException({
          code: 'AGENT_NOT_FOUND',
          message: `Agent with ID "${dto.target.id}" not found`,
        });
      }
    } else if (dto.target.type === 'team') {
      const team = this.db.get<{ id: string }>(
        'SELECT id FROM teams WHERE id = ?',
        [dto.target.id],
      );
      if (!team) {
        throw new UnprocessableEntityException({
          code: 'TEAM_NOT_FOUND',
          message: `Team with ID "${dto.target.id}" not found`,
        });
      }
    }

    if (dto.projectId !== undefined && dto.projectId !== null) {
      const project = this.db.get<{ id: string }>(
        'SELECT id FROM projects WHERE id = ?',
        [dto.projectId],
      );
      if (!project) {
        throw new UnprocessableEntityException({
          code: 'PROJECT_NOT_FOUND',
          message: `Project with ID "${dto.projectId}" not found`,
        });
      }
    }

    if (dto.chatId !== undefined && dto.chatId !== null) {
      const chat = this.db.get<ChatRow>('SELECT * FROM chats WHERE id = ?', [
        dto.chatId,
      ]);
      if (!chat) {
        throw new UnprocessableEntityException({
          code: 'CHAT_NOT_FOUND',
          message: `Chat with ID "${dto.chatId}" not found`,
        });
      }

      const ownerMatches =
        dto.target.type === 'agent'
          ? chat.agent_id === dto.target.id
          : chat.team_id === dto.target.id;

      if (!ownerMatches) {
        throw new UnprocessableEntityException({
          code: 'RUN_CHAT_TARGET_MISMATCH',
          message: `Chat "${dto.chatId}" does not belong to ${dto.target.type} "${dto.target.id}"`,
        });
      }
    }
  }

  private scheduleExecution(runId: string): void {
    const controller = new AbortController();
    const handle: ActiveRunHandle = { controller };
    this.activeRuns.set(runId, handle);

    handle.timer = setTimeout(() => {
      handle.timer = undefined;
      if (this.isShuttingDown || controller.signal.aborted) {
        this.activeRuns.delete(runId);
        return;
      }

      const executionPromise = this.executeRun(runId, controller);
      handle.promise = executionPromise;
      void executionPromise;
    }, 0);

    handle.timer.unref?.();
  }

  private async executeRun(
    runId: string,
    controller: AbortController,
  ): Promise<void> {
    try {
      const existing = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [
        runId,
      ]);
      if (!existing || existing.status !== 'queued') {
        return;
      }

      const running = this.transitionStatus(runId, 'running', {
        startedAt: nowIso(),
      });

      const outcome = await this.executor.execute({
        run: running,
        signal: controller.signal,
      });

      if (this.isShuttingDown) {
        this.safeFinalize(runId, 'failed', {
          endedAt: nowIso(),
          errorCode: SHUTDOWN_REASON.errorCode,
          errorMessage: SHUTDOWN_REASON.errorMessage,
          ...(outcome?.chatId ? { chatId: outcome.chatId } : {}),
        });
        return;
      }

      const latest = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [
        runId,
      ]);
      if (!latest || isTerminalRunStatus(latest.status)) {
        return;
      }

      if (latest.status === 'cancelling' || controller.signal.aborted) {
        if (latest.status === 'running') {
          this.safeFinalize(runId, 'cancelling');
        }
        this.safeFinalize(runId, 'cancelled', {
          endedAt: nowIso(),
          ...(outcome?.chatId ? { chatId: outcome.chatId } : {}),
        });
        return;
      }

      this.safeFinalize(runId, 'succeeded', {
        endedAt: nowIso(),
        ...(outcome?.chatId ? { chatId: outcome.chatId } : {}),
      });
    } catch (error) {
      if (this.isShuttingDown) {
        this.safeFinalize(runId, 'failed', {
          endedAt: nowIso(),
          errorCode: SHUTDOWN_REASON.errorCode,
          errorMessage: SHUTDOWN_REASON.errorMessage,
        });
        return;
      }

      let latest: RunRow | undefined;
      try {
        latest = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [
          runId,
        ]);
      } catch {
        return;
      }

      if (!latest || isTerminalRunStatus(latest.status)) {
        return;
      }

      if (
        latest.status === 'cancelling' ||
        controller.signal.aborted ||
        isAbortLikeError(error)
      ) {
        if (latest.status === 'running') {
          this.safeFinalize(runId, 'cancelling');
        }
        this.safeFinalize(runId, 'cancelled', {
          endedAt: nowIso(),
          errorCode: null,
          errorMessage: null,
        });
        return;
      }

      const { errorCode, errorMessage } = extractSafeFailure(error);
      this.logger.warn(
        `Run ${runId} failed (${errorCode}): ${error instanceof Error ? redactSecrets(error.message) : String(error)}`,
      );
      this.safeFinalize(runId, 'failed', {
        endedAt: nowIso(),
        errorCode,
        errorMessage,
      });
    } finally {
      this.activeRuns.delete(runId);
    }
  }

  private safeFinalize(
    runId: string,
    to: RunStatus,
    patch: RunTransitionPatch = {},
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
