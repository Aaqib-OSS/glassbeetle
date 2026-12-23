/**
 * Closed set of persisted run event types for the initial run-events contract.
 *
 * Future orchestration increments (`task.*`, `tool.*`, `agent.spawned`,
 * `approval.requested`) extend this list via a schema migration rather than
 * allowing arbitrary untyped strings into `run_events`.
 *
 * Token deltas are deliberately excluded: they remain ephemeral on the
 * completion SSE stream and must never be written one row per token.
 */
export const RUN_EVENT_TYPES = [
  'run.started',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'agent.started',
  'agent.completed',
  'message.created',
  'error',
] as const;

/** Discriminator naming what happened in a persisted run event. */
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

/** Event types that mark a run reaching its terminal state. */
export const TERMINAL_RUN_EVENT_TYPES: readonly RunEventType[] = [
  'run.completed',
  'run.failed',
  'run.cancelled',
];

/**
 * Safety cap on persisted events per run.
 *
 * Retention policy:
 * 1. Events are pruned automatically with their owning run via `ON DELETE CASCADE`
 *    when a finished run is deleted (`DELETE /runs/:runId`).
 * 2. A per-run cap (`MAX_EVENTS_PER_RUN`) protects SQLite from unbounded growth
 *    if a future loop or tool-calling workflow malfunctions; once reached,
 *    additional appends are dropped with a warning rather than failing the run.
 */
export const MAX_EVENTS_PER_RUN = 10_000;

/** Returns `true` when `type` signals a run has reached a terminal state. */
export function isTerminalRunEventType(type: RunEventType): boolean {
  return TERMINAL_RUN_EVENT_TYPES.includes(type);
}

/** Raw SQLite row shape for the `run_events` table. */
export interface RunEventRow {
  readonly id: string;
  readonly run_id: string;
  readonly sequence: number;
  readonly occurred_at: string;
  readonly type: RunEventType;
  readonly payload: string;
}

/** Domain representation of a persisted run event. */
export interface RunEventRecord {
  readonly id: string;
  readonly runId: string;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly type: RunEventType;
  readonly payload: Record<string, unknown>;
}
