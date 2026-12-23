/**
 * Discriminator for the unit of work performed by a persisted run step.
 *
 * - `completion`: A provider model completion (single-agent turn, team member
 *   turn, or context compaction).
 * - `delegation`: Delegating work to a sub-agent or team member (reserved for
 *   multi-agent orchestration / swarm work).
 * - `tool_call`: Executing a tool invocation (reserved for upcoming tool
 *   calling increments).
 */
export const RUN_STEP_TYPES = [
  'completion',
  'delegation',
  'tool_call',
] as const;

/** Discriminator for a run step's kind. */
export type RunStepType = (typeof RUN_STEP_TYPES)[number];

/**
 * Lifecycle states for a persisted run step.
 */
export const RUN_STEP_STATUSES = [
  'running',
  'succeeded',
  'failed',
  'cancelled',
] as const;

/** Current lifecycle state of a run step. */
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number];

/** Terminal lifecycle states for a completed run step. */
export type TerminalRunStepStatus = Exclude<RunStepStatus, 'running'>;

/** Raw SQLite row shape for the `run_steps` table. */
export interface RunStepRow {
  readonly id: string;
  readonly run_id: string;
  readonly sequence: number;
  readonly parent_step_id: string | null;
  readonly agent_id: string | null;
  readonly model_id: string | null;
  readonly type: RunStepType;
  readonly status: RunStepStatus;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cost_usd: number | null;
  readonly summary: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Domain representation of a persisted run step. */
export interface RunStepRecord {
  readonly id: string;
  readonly runId: string;
  readonly sequence: number;
  readonly parentStepId: string | null;
  readonly agentId: string | null;
  readonly modelId: string | null;
  readonly type: RunStepType;
  readonly status: RunStepStatus;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly durationMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
  readonly costUsd: number | null;
  readonly summary: Record<string, unknown> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Parameters for opening a new step in `run_steps`. */
export interface StartRunStepParams {
  readonly runId: string;
  readonly type: RunStepType;
  readonly parentStepId?: string | null;
  readonly agentId?: string | null;
  readonly modelId?: string | null;
  readonly summary?: Record<string, unknown> | null;
  readonly startedAt?: string;
}

/** Parameters for finishing a previously started step in `run_steps`. */
export interface CompleteRunStepParams {
  readonly status: TerminalRunStepStatus;
  readonly endedAt?: string;
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly costUsd?: number | null;
  readonly summary?: Record<string, unknown> | null;
}

/** Parses a nullable JSON summary string safely. */
export function parseRunStepSummary(
  raw: string | null,
): Record<string, unknown> | null {
  if (raw === null || raw === '') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/** Maps a SQLite `run_steps` row to its domain record. */
export function mapRunStepRowToRecord(row: RunStepRow): RunStepRecord {
  let durationMs: number | null = null;
  if (row.ended_at !== null) {
    const startMs = Date.parse(row.started_at);
    const endMs = Date.parse(row.ended_at);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
      durationMs = Math.max(0, endMs - startMs);
    }
  }

  const totalTokens =
    row.input_tokens !== null || row.output_tokens !== null
      ? (row.input_tokens ?? 0) + (row.output_tokens ?? 0)
      : null;

  return {
    id: row.id,
    runId: row.run_id,
    sequence: row.sequence,
    parentStepId: row.parent_step_id ?? null,
    agentId: row.agent_id ?? null,
    modelId: row.model_id ?? null,
    type: row.type,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    durationMs,
    inputTokens: row.input_tokens ?? null,
    outputTokens: row.output_tokens ?? null,
    totalTokens,
    costUsd: row.cost_usd ?? null,
    summary: parseRunStepSummary(row.summary),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
