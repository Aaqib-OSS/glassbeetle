import { BadRequestException } from '@nestjs/common';

/**
 * Full public status vocabulary for a task in the work graph (#487).
 *
 * ## Why `blocked` is derived rather than stored
 * The database column stores a task's own lifecycle state (`pending`,
 * `claimed`, `in_progress`, `completed`, `failed`, `cancelled`). Whenever a
 * task's stored status is `pending` and at least one of its entries in
 * `task_dependencies` points to a task whose status is not `completed`, the
 * API reports its effective status as **`blocked`** (and `GET /tasks?status=blocked`
 * / `GET /tasks?status=pending` evaluate the same predicate in SQL).
 *
 * Deriving `blocked` avoids write-amplification and state drift: when a
 * dependency completes, is removed via `PUT /tasks/:taskId/dependencies`, or
 * is deleted (`ON DELETE CASCADE`), every dependent task unblocks immediately
 * without fan-out `UPDATE` triggers or risk of stale rows.
 */
export const TASK_STATUSES = [
  'pending',
  'claimed',
  'in_progress',
  'blocked',
  'completed',
  'failed',
  'cancelled',
] as const;

/** Effective status reported for a task. */
export type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * Subset of {@link TASK_STATUSES} that may be written directly to `tasks.status`.
 * `blocked` is excluded because it is derived from unmet dependencies.
 */
export const WRITABLE_TASK_STATUSES = [
  'pending',
  'claimed',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
] as const;

/** Directly writable lifecycle status of a task. */
export type WritableTaskStatus = (typeof WRITABLE_TASK_STATUSES)[number];

/** Maximum length of a task title in characters. */
export const MAX_TASK_TITLE_LENGTH = 200;

/** Maximum length of a task description in characters. */
export const MAX_TASK_DESCRIPTION_LENGTH = 10_000;

/** Maximum length of a task error message in characters. */
export const MAX_TASK_ERROR_MESSAGE_LENGTH = 2_000;

/**
 * Maximum UTF-8 byte size of a serialized JSON `result` stored on a task
 * (64 KiB).
 *
 * Task `result` is intended for compact structured outcomes (verdicts,
 * summaries, metrics, and resource identifiers). Substantial work products —
 * documents, source files, logs, or binary outputs — belong in the `artifacts`
 * resource (`/api/v1/artifacts`) and should be referenced by artifact ID inside
 * `result`.
 */
export const MAX_TASK_RESULT_BYTES = 64 * 1024;

/** Maximum number of direct dependencies assignable to a single task. */
export const MAX_TASK_DEPENDENCIES = 100;

/** Raw SQLite row shape for the `tasks` table. */
export interface TaskRow {
  readonly id: string;
  readonly run_id: string | null;
  readonly parent_task_id: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly status: TaskStatus;
  readonly assigned_agent_id: string | null;
  readonly created_by_agent_id: string | null;
  readonly result: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Task row enriched with graph counts for response mapping. */
export interface TaskRowWithCounts extends TaskRow {
  readonly subtask_count: number;
  readonly dependency_count: number;
  readonly unmet_dependency_count: number;
}

/**
 * Derives the effective API status from a task's stored status and its unmet
 * dependency count.
 */
export function deriveEffectiveTaskStatus(
  storedStatus: TaskStatus,
  unmetDependencyCount: number,
): TaskStatus {
  if (storedStatus === 'pending' && unmetDependencyCount > 0) {
    return 'blocked';
  }
  return storedStatus;
}

/** Parses a stored JSON `result` column safely. */
export function parseTaskResult(raw: string | null): unknown {
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * Serializes a JSON `result` payload and enforces {@link MAX_TASK_RESULT_BYTES}.
 *
 * @throws BadRequestException (`400 TASK_RESULT_TOO_LARGE`) when the serialized
 *   UTF-8 representation exceeds 64 KiB.
 */
export function serializeTaskResult(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new BadRequestException({
      code: 'INVALID_TASK_RESULT',
      message: 'Task result must be JSON-serializable',
    });
  }

  if (serialized === undefined) {
    return null;
  }

  const byteLength = Buffer.byteLength(serialized, 'utf-8');
  if (byteLength > MAX_TASK_RESULT_BYTES) {
    throw new BadRequestException({
      code: 'TASK_RESULT_TOO_LARGE',
      message: `Task result exceeds the ${MAX_TASK_RESULT_BYTES}-byte (${MAX_TASK_RESULT_BYTES / 1024} KiB) limit (${byteLength} bytes). Store large outputs as artifacts (/api/v1/artifacts) and reference their IDs in result.`,
    });
  }

  return serialized;
}
