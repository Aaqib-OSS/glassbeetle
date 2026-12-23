import {
  BadRequestException,
  Injectable,
  Logger,
  type MessageEvent,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { newId } from '../../common/persistence/identifiers.js';
import { serializeJsonColumn } from '../../common/persistence/row-mapping.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import { type RunEventDto, mapRunEventRowToDto } from './dto/run-event.dto.js';
import {
  MAX_EVENTS_PER_RUN,
  type RunEventRow,
  type RunEventType,
  isTerminalRunEventType,
} from './run-events.types.js';
import { type RunRow, isTerminalRunStatus } from './runs.types.js';

const NON_NEGATIVE_INT_RE = /^(0|[1-9]\d*)$/;
const UUID_V7_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Options for streaming a single run's event log via replay-then-follow SSE. */
export interface StreamRunEventsOptions {
  /** Replay events strictly after this per-run sequence number. */
  readonly after?: number;
  /** Optional SSE `Last-Event-ID` header value (per-run sequence number). */
  readonly lastEventId?: string;
}

/** Options for streaming live workspace-wide events over SSE. */
export interface StreamWorkspaceEventsOptions {
  /** Optional event type filter. */
  readonly type?: RunEventType;
  /** Optional run identifier filter. */
  readonly runId?: string;
  /** Optional SSE `Last-Event-ID` header value (event UUIDv7, or sequence when `runId` is set). */
  readonly lastEventId?: string;
}

/**
 * Append-only persistence and live SSE fan-out service for `run_events`.
 *
 * ## Transport & Fan-Out Choice
 * Glassbeetle runs as a single local-first desktop process
 * (`docs/realtime-transport.md`), so an in-process RxJS `Subject` is
 * sufficient to fan out committed events to any number of open SSE connections
 * without an external message broker.
 *
 * ## Non-Fatal Persistence Guarantee (#249)
 * {@link append} is bookkeeping: it executes outside any outer completion or
 * status transaction, wraps SQLite writes in `try/catch`, logs failures, and
 * returns `null` rather than throwing. A failed event insert can never fail or
 * roll back the run that emitted it.
 *
 * ## Replay-Then-Follow Seam Safety
 * To guarantee neither gaps nor duplicates when a client connects while a run
 * is actively emitting:
 * 1. Subscribe to the in-process `Subject` *first*, buffering live arrivals.
 * 2. Read the committed history from SQLite synchronously (`sequence > after`).
 * 3. Emit the replayed rows in sequence order, advancing `lastEmittedSequence`.
 * 4. Drain the live buffer, emitting only events with `sequence > lastEmittedSequence`.
 * 5. Switch to direct live forwarding while continuing to guard with
 *    `sequence > lastEmittedSequence`.
 *
 * ## Retention Policy
 * - Events are append-only and never mutated or individually deleted; they are
 *   pruned automatically with their owning run via `ON DELETE CASCADE` on
 *   `DELETE /runs/:runId`.
 * - Each run is capped at {@link MAX_EVENTS_PER_RUN} (10,000) persisted rows so
 *   a runaway loop cannot exhaust disk space; events past the cap are dropped
 *   with a warning without failing the run.
 * - High-frequency token deltas remain ephemeral on the completion SSE stream
 *   and are never written to `run_events`.
 */
@Injectable()
export class RunEventsService implements OnModuleDestroy {
  private readonly logger = new Logger(RunEventsService.name);
  private readonly liveEvents$ = new Subject<RunEventDto>();

  constructor(private readonly db: DatabaseService) {}

  /**
   * Completes the live fan-out subject on shutdown so open SSE connections
   * close cleanly rather than hanging application teardown.
   */
  onModuleDestroy(): void {
    this.liveEvents$.complete();
  }

  /**
   * Appends a single event to `run_events` with an atomically allocated
   * monotonic `sequence` per run, then fans it out to open SSE subscribers.
   *
   * Strictly non-fatal: catches and logs any SQLite error and returns `null`
   * so event logging can never fail or roll back the work being recorded.
   */
  append(
    runId: string,
    type: RunEventType,
    payload: Record<string, unknown> = {},
  ): RunEventDto | null {
    const maxRetries = 3;
    const serializedPayload = serializeJsonColumn(payload);

    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try {
        const id = newId();
        const occurredAt = nowIso();

        const nextSeqRow = this.db.get<{ next_seq: number }>(
          'SELECT COALESCE(MAX(sequence), 0) + 1 AS next_seq FROM run_events WHERE run_id = ?',
          [runId],
        );
        const sequence = nextSeqRow?.next_seq ?? 1;

        if (sequence > MAX_EVENTS_PER_RUN) {
          if (sequence === MAX_EVENTS_PER_RUN + 1) {
            this.logger.warn(
              `Run ${runId} reached MAX_EVENTS_PER_RUN (${MAX_EVENTS_PER_RUN}); dropping further run_events`,
            );
          }
          return null;
        }

        const inserted = this.db.get<RunEventRow>(
          `INSERT INTO run_events (id, run_id, sequence, occurred_at, type, payload)
           VALUES (?, ?, ?, ?, ?, ?)
           RETURNING id, run_id, sequence, occurred_at, type, payload`,
          [id, runId, sequence, occurredAt, type, serializedPayload],
        );

        if (!inserted) {
          return null;
        }

        const event = mapRunEventRowToDto(inserted);
        this.liveEvents$.next(event);
        return event;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code: unknown }).code)
            : '';

        const isUniqueCollision =
          code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          message.includes(
            'UNIQUE constraint failed: run_events.run_id, run_events.sequence',
          );

        if (isUniqueCollision && attempt < maxRetries) {
          continue;
        }

        this.logger.warn(
          `Failed to persist run event "${type}" for run ${runId}: ${message}`,
        );
        return null;
      }
    }

    return null;
  }

  /**
   * Lists persisted events for a run strictly after `afterSequence`, in
   * strictly ascending sequence order.
   */
  listForRun(runId: string, afterSequence = 0): RunEventDto[] {
    const rows = this.db.all<RunEventRow>(
      `SELECT id, run_id, sequence, occurred_at, type, payload
       FROM run_events
       WHERE run_id = ? AND sequence > ?
       ORDER BY sequence ASC`,
      [runId, afterSequence],
    );
    return rows.map(mapRunEventRowToDto);
  }

  /**
   * Builds a replay-then-follow SSE `Observable<MessageEvent>` for a single run.
   *
   * Validates that the run exists synchronously before returning the stream so
   * unknown IDs answer `404 RUN_NOT_FOUND` rather than opening an SSE response.
   * Completes automatically once all events of a terminal run have been emitted.
   */
  streamRunEvents(
    runId: string,
    options: StreamRunEventsOptions = {},
  ): Observable<MessageEvent> {
    const run = this.db.get<Pick<RunRow, 'id' | 'status'>>(
      'SELECT id, status FROM runs WHERE id = ?',
      [runId],
    );
    if (!run) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: `Run with ID "${runId}" not found`,
      });
    }

    const parsedLastEventId = this.parseSequenceHeader(options.lastEventId);
    const afterSequence = Math.max(options.after ?? 0, parsedLastEventId ?? 0);

    return new Observable<MessageEvent>((subscriber) => {
      let replaying = true;
      let lastEmittedSeq = afterSequence;
      let sawTerminalEvent = false;
      const buffered: RunEventDto[] = [];

      const emitEvent = (event: RunEventDto): boolean => {
        if (event.sequence <= lastEmittedSeq) {
          return false;
        }
        lastEmittedSeq = event.sequence;
        subscriber.next({
          id: String(event.sequence),
          type: event.type,
          data: event,
        });
        if (isTerminalRunEventType(event.type)) {
          sawTerminalEvent = true;
        }
        return true;
      };

      // 1. Subscribe BEFORE reading SQLite so no live event is missed at the seam.
      const subscription = this.liveEvents$.subscribe({
        next: (event) => {
          if (event.runId !== runId) {
            return;
          }
          if (replaying) {
            buffered.push(event);
            return;
          }
          emitEvent(event);
          if (sawTerminalEvent) {
            subscriber.complete();
          }
        },
        complete: () => {
          if (!subscriber.closed) {
            subscriber.complete();
          }
        },
      });

      try {
        // 2. Replay committed rows strictly after the resume cursor.
        const history = this.listForRun(runId, afterSequence);
        for (const event of history) {
          if (subscriber.closed) {
            return () => subscription.unsubscribe();
          }
          emitEvent(event);
        }

        // 3. Drain any live events that arrived while replaying (deduplicated by sequence).
        for (const event of buffered) {
          if (subscriber.closed) {
            return () => subscription.unsubscribe();
          }
          emitEvent(event);
        }
        buffered.length = 0;
        replaying = false;

        // 4. If the run is already terminal (or a terminal event was just emitted),
        //    close the stream cleanly so callers reading finished runs terminate.
        const latestRun = this.db.get<Pick<RunRow, 'status'>>(
          'SELECT status FROM runs WHERE id = ?',
          [runId],
        );
        if (
          sawTerminalEvent ||
          !latestRun ||
          isTerminalRunStatus(latestRun.status)
        ) {
          subscriber.complete();
        }
      } catch (error) {
        subscriber.error(error);
      }

      return () => {
        subscription.unsubscribe();
      };
    });
  }

  /**
   * Builds a workspace-wide live SSE stream (`GET /api/v1/events`) filtered by
   * optional `type` and `runId`.
   *
   * When `Last-Event-ID` is supplied (UUIDv7 event ID, or integer sequence when
   * `runId` is set), replays missed matching events first without gaps or
   * duplicates before switching to live fan-out.
   */
  streamWorkspaceEvents(
    options: StreamWorkspaceEventsOptions = {},
  ): Observable<MessageEvent> {
    const resume = this.parseWorkspaceResumeCursor(
      options.lastEventId,
      options.runId,
    );

    const matchesFilter = (event: RunEventDto): boolean => {
      if (options.runId !== undefined && event.runId !== options.runId) {
        return false;
      }
      if (options.type !== undefined && event.type !== options.type) {
        return false;
      }
      return true;
    };

    return new Observable<MessageEvent>((subscriber) => {
      let replaying = resume !== null;
      const seenIds = new Set<string>();
      const buffered: RunEventDto[] = [];

      const emitEvent = (event: RunEventDto): void => {
        if (!matchesFilter(event) || seenIds.has(event.id)) {
          return;
        }
        seenIds.add(event.id);
        subscriber.next({
          id: options.runId ? String(event.sequence) : event.id,
          type: event.type,
          data: event,
        });
      };

      const subscription = this.liveEvents$.subscribe({
        next: (event) => {
          if (!matchesFilter(event)) {
            return;
          }
          if (replaying) {
            buffered.push(event);
            return;
          }
          emitEvent(event);
        },
        complete: () => {
          if (!subscriber.closed) {
            subscriber.complete();
          }
        },
      });

      if (resume !== null) {
        try {
          const conditions: string[] = [];
          const params: unknown[] = [];

          if (options.runId !== undefined) {
            conditions.push('run_id = ?');
            params.push(options.runId);
          }
          if (options.type !== undefined) {
            conditions.push('type = ?');
            params.push(options.type);
          }

          let orderClause: string;
          if (resume.kind === 'sequence') {
            conditions.push('sequence > ?');
            params.push(resume.value);
            orderClause = 'ORDER BY sequence ASC';
          } else {
            // Use SQLite's strictly monotonic append-order rowid when the
            // anchor event still exists, because two UUIDv7 values generated
            // in the same millisecond have random sub-millisecond bits and
            // are not guaranteed to sort in exact insertion order.
            const anchor = this.db.get<{ rowid: number }>(
              'SELECT rowid FROM run_events WHERE id = ?',
              [resume.value],
            );
            if (anchor !== undefined) {
              conditions.push('rowid > ?');
              params.push(anchor.rowid);
            } else {
              conditions.push('id > ?');
              params.push(resume.value);
            }
            orderClause = 'ORDER BY rowid ASC';
          }

          const rows = this.db.all<RunEventRow>(
            `SELECT id, run_id, sequence, occurred_at, type, payload
             FROM run_events
             WHERE ${conditions.join(' AND ')}
             ${orderClause}`,
            params,
          );

          for (const row of rows) {
            if (subscriber.closed) {
              return () => subscription.unsubscribe();
            }
            emitEvent(mapRunEventRowToDto(row));
          }

          for (const event of buffered) {
            if (subscriber.closed) {
              return () => subscription.unsubscribe();
            }
            emitEvent(event);
          }
          buffered.length = 0;
          replaying = false;
        } catch (error) {
          subscriber.error(error);
        }
      }

      return () => {
        subscription.unsubscribe();
      };
    });
  }

  private parseSequenceHeader(raw?: string): number | null {
    if (raw === undefined || raw.trim() === '') {
      return null;
    }
    const trimmed = raw.trim();
    if (!NON_NEGATIVE_INT_RE.test(trimmed)) {
      throw new BadRequestException({
        code: 'INVALID_LAST_EVENT_ID',
        message: 'Last-Event-ID must be a non-negative integer sequence',
      });
    }
    return Number(trimmed);
  }

  private parseWorkspaceResumeCursor(
    raw: string | undefined,
    runId: string | undefined,
  ):
    | { readonly kind: 'sequence'; readonly value: number }
    | { readonly kind: 'id'; readonly value: string }
    | null {
    if (raw === undefined || raw.trim() === '') {
      return null;
    }
    const trimmed = raw.trim();

    if (runId !== undefined && NON_NEGATIVE_INT_RE.test(trimmed)) {
      return { kind: 'sequence', value: Number(trimmed) };
    }

    if (UUID_V7_RE.test(trimmed)) {
      return { kind: 'id', value: trimmed };
    }

    throw new BadRequestException({
      code: 'INVALID_LAST_EVENT_ID',
      message: runId
        ? 'Last-Event-ID must be a UUIDv7 event ID or non-negative sequence number'
        : 'Last-Event-ID must be a valid UUIDv7 event ID',
    });
  }
}
