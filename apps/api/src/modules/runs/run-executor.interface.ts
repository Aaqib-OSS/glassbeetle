import type { RunRecord } from './runs.types.js';

/**
 * Dependency-injection token for the {@link RunExecutor} implementation.
 *
 * Kept behind an interface so future execution engines (for example a swarm
 * or workflow executor) can be swapped or composed alongside the default
 * inference-backed executor without changing the run lifecycle controller
 * or persistence layer.
 */
export const RUN_EXECUTOR = Symbol('RUN_EXECUTOR');

/**
 * Execution context passed to {@link RunExecutor.execute}.
 */
export interface RunExecutionContext {
  /** Snapshot of the run record as it entered `running`. */
  readonly run: RunRecord;
  /**
   * Cancellation signal aborted when `POST /runs/:runId/cancel` is called or
   * the API process is shutting down.
   */
  readonly signal: AbortSignal;
}

/**
 * Optional metadata returned by a {@link RunExecutor} upon completion.
 */
export interface RunExecutionOutcome {
  /** Backing chat identifier created or used during execution, if any. */
  readonly chatId?: string;
}

/**
 * Strategy interface for executing a persisted run.
 */
export interface RunExecutor {
  /**
   * Runs the work described by `context.run`, honouring `context.signal` for
   * cooperative cancellation.
   */
  execute(context: RunExecutionContext): Promise<RunExecutionOutcome | void>;
}
