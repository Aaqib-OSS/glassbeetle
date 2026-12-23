import { Injectable, Logger } from '@nestjs/common';
import { newId } from '../../common/persistence/identifiers.js';
import { nowIso } from '../../common/persistence/timestamps.js';
import { DatabaseService } from '../../database/database.service.js';
import {
  mapRunStepRowToRecord,
  type CompleteRunStepParams,
  type RunStepRecord,
  type RunStepRow,
  type StartRunStepParams,
} from './run-steps.types.js';

const MAX_SEQUENCE_RETRIES = 3;

/**
 * Non-fatal persistence service for structured execution steps (`run_steps`).
 *
 * Each step captures one discrete unit of work inside a persisted run — for
 * example, a single provider completion call or a team member turn — together
 * with its optional parent link (for nested execution trees), agent/model
 * attribution, timings, token counts, cost, and a compact JSON summary.
 *
 * Following the #249 non-fatal bookkeeping rule, step writes run outside any
 * completion or message transaction and never throw back to the caller: a
 * failed step write is logged and returns `null` so execution is never rolled
 * back by telemetry.
 */
@Injectable()
export class RunStepsService {
  private readonly logger = new Logger(RunStepsService.name);

  constructor(private readonly db: DatabaseService) {}

  /**
   * Opens a new step in `running` state with the next monotonic sequence for
   * `params.runId`.
   *
   * Returns `null` without throwing if persistence fails.
   */
  startStep(params: StartRunStepParams): RunStepRecord | null {
    const id = newId();
    const now = params.startedAt ?? nowIso();
    const summaryJson =
      params.summary !== undefined && params.summary !== null
        ? JSON.stringify(params.summary)
        : null;

    for (let attempt = 1; attempt <= MAX_SEQUENCE_RETRIES; attempt++) {
      try {
        const row = this.db.get<RunStepRow>(
          `INSERT INTO run_steps (
             id, run_id, sequence, parent_step_id, agent_id, model_id,
             type, status, started_at, ended_at,
             input_tokens, output_tokens, cost_usd, summary,
             created_at, updated_at
           ) VALUES (
             ?, ?,
             (SELECT COALESCE(MAX(sequence), 0) + 1 FROM run_steps WHERE run_id = ?),
             ?, ?, ?, ?, 'running', ?, NULL,
             NULL, NULL, NULL, ?,
             ?, ?
           )
           RETURNING *`,
          [
            id,
            params.runId,
            params.runId,
            params.parentStepId ?? null,
            params.agentId ?? null,
            params.modelId ?? null,
            params.type,
            now,
            summaryJson,
            now,
            now,
          ],
        );

        return row ? mapRunStepRowToRecord(row) : null;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';

        const isSequenceCollision =
          code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          message.includes(
            'UNIQUE constraint failed: run_steps.run_id, run_steps.sequence',
          );

        if (isSequenceCollision && attempt < MAX_SEQUENCE_RETRIES) {
          continue;
        }

        this.logger.warn(
          `Failed to start run step (${params.type}) for run ${params.runId}: ${message}`,
        );
        return null;
      }
    }

    return null;
  }

  /**
   * Finalizes a previously started step with its terminal status, end
   * timestamp, token counts, cost, and summary.
   *
   * No-op when `stepId` is null or undefined. Returns `null` without throwing
   * if persistence fails.
   */
  completeStep(
    stepId: string | null | undefined,
    params: CompleteRunStepParams,
  ): RunStepRecord | null {
    if (!stepId) {
      return null;
    }

    const endedAt = params.endedAt ?? nowIso();
    const summaryJson =
      params.summary !== undefined
        ? params.summary === null
          ? null
          : JSON.stringify(params.summary)
        : undefined;

    try {
      const setClauses = [
        'status = ?',
        'ended_at = ?',
        'input_tokens = ?',
        'output_tokens = ?',
        'cost_usd = ?',
        'updated_at = ?',
      ];
      const sqlParams: unknown[] = [
        params.status,
        endedAt,
        params.inputTokens ?? null,
        params.outputTokens ?? null,
        params.costUsd ?? null,
        endedAt,
      ];

      if (summaryJson !== undefined) {
        setClauses.push('summary = ?');
        sqlParams.push(summaryJson);
      }

      sqlParams.push(stepId);

      const row = this.db.get<RunStepRow>(
        `UPDATE run_steps
         SET ${setClauses.join(', ')}
         WHERE id = ?
         RETURNING *`,
        sqlParams,
      );

      return row ? mapRunStepRowToRecord(row) : null;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to complete run step ${stepId}: ${message}`);
      return null;
    }
  }
}
