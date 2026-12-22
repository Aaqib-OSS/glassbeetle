import { ConflictException } from '@nestjs/common';

/**
 * Supported execution target kinds for a run.
 *
 * Future increments (`swarm`, `workflow`) extend this tuple without changing
 * the run envelope or lifecycle endpoints.
 */
export const RUN_TARGET_TYPES = ['agent', 'team'] as const;

/** Discriminator for what entity a run executes. */
export type RunTargetType = (typeof RUN_TARGET_TYPES)[number];

/**
 * All states in the run lifecycle status machine.
 *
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
 */
export const RUN_STATUSES = [
  'queued',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
] as const;

/** Current lifecycle state of a persisted run. */
export type RunStatus = (typeof RUN_STATUSES)[number];

/** States from which no further transition is possible. */
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  'succeeded',
  'failed',
  'cancelled',
];

/** States representing work that has not yet reached a terminal outcome. */
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  'queued',
  'running',
  'cancelling',
];

/**
 * Exhaustive transition table for the run status machine.
 *
 * Every state write in `RunsService` passes through
 * {@link assertValidRunTransition} rather than trusting callers.
 */
export const ALLOWED_RUN_TRANSITIONS: Readonly<
  Record<RunStatus, readonly RunStatus[]>
> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'cancelling'],
  cancelling: ['cancelled', 'failed'],
  succeeded: [],
  failed: [],
  cancelled: [],
};

/** Returns `true` when `status` is terminal (`succeeded`, `failed`, or `cancelled`). */
export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

/** Returns `true` when transitioning `from -> to` is permitted by the status machine. */
export function isValidRunTransition(from: RunStatus, to: RunStatus): boolean {
  return ALLOWED_RUN_TRANSITIONS[from].includes(to);
}

/**
 * Asserts that `from -> to` is a legal transition in the run status machine.
 *
 * @throws ConflictException with domain code `INVALID_RUN_TRANSITION` when disallowed.
 */
export function assertValidRunTransition(
  runId: string,
  from: RunStatus,
  to: RunStatus,
): void {
  if (!isValidRunTransition(from, to)) {
    throw new ConflictException({
      code: 'INVALID_RUN_TRANSITION',
      message: `Cannot transition run "${runId}" from "${from}" to "${to}"`,
    });
  }
}

/** Raw SQLite row shape for the `runs` table. */
export interface RunRow {
  readonly id: string;
  readonly target_type: RunTargetType;
  readonly target_id: string;
  readonly project_id: string | null;
  readonly chat_id: string | null;
  readonly status: RunStatus;
  readonly input: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Target descriptor identifying what entity a run executes. */
export interface RunTarget {
  readonly type: RunTargetType;
  readonly id: string;
}

/**
 * Optional operation discriminator carried inside {@link RunInput}.
 *
 * Compaction (`POST /chats/:chatId/compact`) records `operation: 'compaction'`
 * on a run targeting the chat's existing `agent` or `team` rather than adding
 * `'compaction'` to {@link RUN_TARGET_TYPES}. `target` identifies *who* is
 * executing (an entity with its own UUIDv7), whereas compaction is an operation
 * that agent or team performs on a chat. Keeping `target_type` to real entities
 * preserves schema invariants and ensures per-agent / per-team run listings
 * include compaction runs automatically.
 */
export const RUN_OPERATIONS = ['completion', 'compaction'] as const;

/** Discriminator for the operation a run performs. */
export type RunOperation = (typeof RUN_OPERATIONS)[number];

/** Input payload supplied when launching a run. */
export interface RunInput {
  readonly instruction: string;
  readonly operation?: RunOperation;
}

/** Domain representation of a persisted run handed to executors. */
export interface RunRecord {
  readonly id: string;
  readonly target: RunTarget;
  readonly projectId: string | null;
  readonly chatId: string | null;
  readonly status: RunStatus;
  readonly input: RunInput;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}
