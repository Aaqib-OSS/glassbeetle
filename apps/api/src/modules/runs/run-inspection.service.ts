import { Injectable, NotFoundException } from '@nestjs/common';
import {
  createPaginatedResponse,
  type PaginatedResponse,
} from '../../common/pagination/paginated-response.dto.js';
import {
  buildPaginationSqlFragment,
  escapeLikePattern,
} from '../../common/pagination/sql-query-builder.js';
import { DatabaseService } from '../../database/database.service.js';
import { ALLOWED_ARTIFACT_SORT_COLUMNS } from '../artifacts/artifacts.service.js';
import {
  mapArtifactRowToResponse,
  type ArtifactResponseDto,
  type ArtifactRow,
} from '../artifacts/dto/index.js';
import {
  type ListRunArtifactsQueryDto,
  type ListRunParticipantsQueryDto,
  type ListRunStepsQueryDto,
  type RunCostStatus,
  type RunParticipantResponseDto,
  type RunResultResponseDto,
  type RunStepResponseDto,
  type RunUsageByAgentDto,
  type RunUsageByModelDto,
  type RunUsageMetricsDto,
  type RunUsageResponseDto,
} from './dto/run-inspection.dto.js';
import {
  mapRunStepRowToRecord,
  parseRunStepSummary,
  type RunStepRow,
  type RunStepType,
} from './run-steps.types.js';
import { type RunInput, type RunOperation, type RunRow } from './runs.types.js';

/** Allow-listed sort columns for `GET /runs/:runId/steps`. */
export const ALLOWED_RUN_STEP_SORT_COLUMNS: Readonly<Record<string, string>> = {
  sequence: 's.sequence',
  startedAt: 's.started_at',
  started_at: 's.started_at',
  endedAt: 's.ended_at',
  ended_at: 's.ended_at',
  createdAt: 's.created_at',
  created_at: 's.created_at',
  status: 's.status',
  type: 's.type',
  id: 's.id',
};

/** Allow-listed sort columns for `GET /runs/:runId/participants`. */
export const ALLOWED_RUN_PARTICIPANT_SORT_COLUMNS: Readonly<
  Record<string, string>
> = {
  firstStepSequence: 'first_step_sequence',
  first_step_sequence: 'first_step_sequence',
  stepCount: 'step_count',
  step_count: 'step_count',
  agentName: 'agent_name',
  agent_name: 'agent_name',
  agentId: 'agent_id',
  agent_id: 'agent_id',
};

/** Rounds monetary amounts to microdollar precision (6 decimal places). */
function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

interface RawUsageAggRow {
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cost_usd: number | null;
  readonly event_count: number;
  readonly priced_event_count: number;
  readonly unknown_cost_count: number;
  readonly unknown_tokens_count: number;
}

/**
 * Builds an honest {@link RunUsageMetricsDto} from a raw SQL aggregation row.
 *
 * Explicitly distinguishes:
 * - `none`: 0 events (`costUsd = 0`)
 * - `known`: all events priced (`costUsd = roundCost(sum)`)
 * - `partial`: mixed priced and unpriced events (`costUsd = roundCost(sum)`)
 * - `unknown`: >=1 events and all have `cost_usd IS NULL` (`costUsd = null`,
 *   never misleadingly reporting `0.00`)
 */
function buildUsageMetrics(row: RawUsageAggRow | undefined) {
  const eventCount = Number(row?.event_count ?? 0);
  const pricedEventCount = Number(row?.priced_event_count ?? 0);
  const unknownCostEventCount = Number(row?.unknown_cost_count ?? 0);
  const unknownTokensEventCount = Number(row?.unknown_tokens_count ?? 0);
  const inputTokens = Math.round(Number(row?.input_tokens ?? 0));
  const outputTokens = Math.round(Number(row?.output_tokens ?? 0));

  let costStatus: RunCostStatus;
  let costUsd: number | null;

  if (eventCount === 0) {
    costStatus = 'none';
    costUsd = 0;
  } else if (pricedEventCount === 0 && unknownCostEventCount > 0) {
    costStatus = 'unknown';
    costUsd = null;
  } else if (unknownCostEventCount > 0) {
    costStatus = 'partial';
    costUsd = roundCost(Number(row?.cost_usd ?? 0));
  } else {
    costStatus = 'known';
    costUsd = roundCost(Number(row?.cost_usd ?? 0));
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    costUsd,
    costStatus,
    eventCount,
    pricedEventCount,
    unknownCostEventCount,
    unknownTokensEventCount,
  } satisfies RunUsageMetricsDto;
}

function parseRunOperation(rawInput: string): RunOperation {
  try {
    const parsed = JSON.parse(rawInput) as Partial<RunInput>;
    if (parsed.operation === 'compaction') {
      return 'compaction';
    }
  } catch {
    // Fall back to default completion operation
  }
  return 'completion';
}

/**
 * Read-only inspection service for structured run details (#486):
 * - `GET /runs/:runId/steps` & `GET /runs/:runId/steps/:stepId`
 * - `GET /runs/:runId/usage` (reads `usage_events` by `run_id` directly)
 * - `GET /runs/:runId/result` (defined per target type, compact output + IDs)
 * - `GET /runs/:runId/participants` (agents that executed steps in the run)
 * - `GET /runs/:runId/artifacts` (artifacts linked via `artifacts.run_id`)
 */
@Injectable()
export class RunInspectionService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Lists execution steps for a run in deterministic order (default
   * `sequence ASC`), returning a flat collection where nested steps carry
   * `parentStepId` so clients can construct a tree.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  listSteps(
    runId: string,
    query: Partial<ListRunStepsQueryDto> = {},
  ): PaginatedResponse<RunStepResponseDto> {
    this.requireRun(runId);

    const conditions: string[] = ['s.run_id = ?'];
    const filterParams: unknown[] = [runId];

    if (query.status !== undefined) {
      conditions.push('s.status = ?');
      filterParams.push(query.status);
    }

    if (query.type !== undefined) {
      conditions.push('s.type = ?');
      filterParams.push(query.type);
    }

    if (query.agentId !== undefined) {
      if (query.agentId === 'null' || query.agentId === '') {
        conditions.push('s.agent_id IS NULL');
      } else {
        conditions.push('s.agent_id = ?');
        filterParams.push(query.agentId);
      }
    }

    if (query.parentStepId !== undefined) {
      if (query.parentStepId === 'null' || query.parentStepId === '') {
        conditions.push('s.parent_step_id IS NULL');
      } else {
        conditions.push('s.parent_step_id = ?');
        filterParams.push(query.parentStepId);
      }
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const total =
      this.db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM run_steps s ${whereClause}`,
        filterParams,
      )?.total ?? 0;

    const sqlFragment = buildPaginationSqlFragment({
      query: {
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
        sort: query.sort,
        order: query.order,
      },
      allowedSortColumns: ALLOWED_RUN_STEP_SORT_COLUMNS,
      defaultSortKey: 'sequence',
      defaultOrder: 'asc',
      tiebreakerColumn: 's.id',
    });

    const rows = this.db.all<RunStepRow>(
      `SELECT s.* FROM run_steps s ${whereClause} ${sqlFragment.clauseSql}`,
      [...filterParams, ...sqlFragment.params],
    );

    const items = rows.map(mapRunStepRowToRecord);
    return createPaginatedResponse(
      items,
      total,
      sqlFragment.params[0],
      sqlFragment.params[1],
    );
  }

  /**
   * Retrieves a single step belonging to a run.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   * @throws NotFoundException (`404 RUN_STEP_NOT_FOUND`) when the step does not
   *   exist or belongs to a different run.
   */
  getStep(runId: string, stepId: string): RunStepResponseDto {
    this.requireRun(runId);

    const row = this.db.get<RunStepRow>(
      'SELECT * FROM run_steps WHERE run_id = ? AND id = ?',
      [runId, stepId],
    );

    if (!row) {
      throw new NotFoundException({
        code: 'RUN_STEP_NOT_FOUND',
        message: `Step with ID "${stepId}" not found for run "${runId}"`,
      });
    }

    return mapRunStepRowToRecord(row);
  }

  /**
   * Aggregates token consumption and monetary cost for a run directly from
   * `usage_events WHERE run_id = :runId` — overall, per agent, and per model.
   *
   * Never reports `0.00` for unpriced calls: when calls were recorded without a
   * `cost_usd`, `costUsd` is `null` and `costStatus` is `'unknown'`.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  getUsage(runId: string): RunUsageResponseDto {
    this.requireRun(runId);

    const totalsRow = this.db.get<RawUsageAggRow>(
      `SELECT
         COALESCE(SUM(input_tokens), 0)                                            AS input_tokens,
         COALESCE(SUM(output_tokens), 0)                                           AS output_tokens,
         SUM(cost_usd)                                                             AS cost_usd,
         COUNT(*)                                                                  AS event_count,
         COUNT(cost_usd)                                                           AS priced_event_count,
         COUNT(CASE WHEN cost_usd IS NULL THEN 1 END)                              AS unknown_cost_count,
         COUNT(CASE WHEN input_tokens IS NULL OR output_tokens IS NULL THEN 1 END) AS unknown_tokens_count
       FROM usage_events
       WHERE run_id = ?`,
      [runId],
    );

    const agentRows = this.db.all<
      RawUsageAggRow & {
        readonly agent_id: string | null;
        readonly agent_name: string | null;
      }
    >(
      `SELECT
         u.agent_id                                                                AS agent_id,
         a.name                                                                    AS agent_name,
         COALESCE(SUM(u.input_tokens), 0)                                          AS input_tokens,
         COALESCE(SUM(u.output_tokens), 0)                                         AS output_tokens,
         SUM(u.cost_usd)                                                           AS cost_usd,
         COUNT(*)                                                                  AS event_count,
         COUNT(u.cost_usd)                                                         AS priced_event_count,
         COUNT(CASE WHEN u.cost_usd IS NULL THEN 1 END)                            AS unknown_cost_count,
         COUNT(CASE WHEN u.input_tokens IS NULL OR u.output_tokens IS NULL THEN 1 END) AS unknown_tokens_count
       FROM usage_events u
       LEFT JOIN agents a ON a.id = u.agent_id
       WHERE u.run_id = ?
       GROUP BY u.agent_id
       ORDER BY u.agent_id ASC`,
      [runId],
    );

    const modelRows = this.db.all<
      RawUsageAggRow & {
        readonly model_id: string | null;
        readonly model_identifier: string | null;
        readonly display_name: string | null;
        readonly provider_id: string | null;
      }
    >(
      `SELECT
         u.model_id                                                                AS model_id,
         m.model_identifier                                                        AS model_identifier,
         m.display_name                                                            AS display_name,
         COALESCE(m.provider_id, u.provider_id)                                    AS provider_id,
         COALESCE(SUM(u.input_tokens), 0)                                          AS input_tokens,
         COALESCE(SUM(u.output_tokens), 0)                                         AS output_tokens,
         SUM(u.cost_usd)                                                           AS cost_usd,
         COUNT(*)                                                                  AS event_count,
         COUNT(u.cost_usd)                                                         AS priced_event_count,
         COUNT(CASE WHEN u.cost_usd IS NULL THEN 1 END)                            AS unknown_cost_count,
         COUNT(CASE WHEN u.input_tokens IS NULL OR u.output_tokens IS NULL THEN 1 END) AS unknown_tokens_count
       FROM usage_events u
       LEFT JOIN models m ON m.id = u.model_id
       WHERE u.run_id = ?
       GROUP BY u.model_id
       ORDER BY u.model_id ASC`,
      [runId],
    );

    const byAgent: RunUsageByAgentDto[] = agentRows.map((row) => ({
      agentId: row.agent_id ?? null,
      agentName: row.agent_name ?? null,
      ...buildUsageMetrics(row),
    }));

    const byModel: RunUsageByModelDto[] = modelRows.map((row) => ({
      modelId: row.model_id ?? null,
      modelIdentifier: row.model_identifier ?? null,
      displayName: row.display_name ?? null,
      providerId: row.provider_id ?? null,
      ...buildUsageMetrics(row),
    }));

    return {
      runId,
      totals: buildUsageMetrics(totalsRow),
      byAgent,
      byModel,
    };
  }

  /**
   * Returns the compact output and deliverable references for a run.
   *
   * ## Result Definition per Target Type
   * - **`agent`**:
   *   - `operation: 'completion'`: the single assistant reply text produced by
   *     the run, its `outputMessageId`, and `messageIds` containing that ID.
   *   - `operation: 'compaction'`: the chat's updated `contextSummary`.
   * - **`team`**:
   *   - `operation: 'completion'`: the final assistant turn's reply text
   *     (`output` / `outputMessageId`) plus the ordered `messageIds` produced
   *     across all member turns during this run (IDs only, never the full chat
   *     transcript).
   *   - `operation: 'compaction'`: the chat's updated `contextSummary`.
   * - **Future targets (`swarm`, `workflow`)**:
   *   - The consolidated final answer in `output` plus deliverable `artifactIds`.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  getResult(runId: string): RunResultResponseDto {
    const run = this.requireRun(runId);
    const operation = parseRunOperation(run.input);

    const artifactIds = this.db
      .all<{ id: string }>(
        'SELECT id FROM artifacts WHERE run_id = ? ORDER BY created_at ASC, id ASC',
        [runId],
      )
      .map((row) => row.id);

    // Collect ordered assistant message IDs produced during this run.
    // Prefer run_steps summaries; fall back to run_events (message.created)
    // for runs executed before steps existed or when a step write failed.
    const messageIdSet = new Set<string>();
    const orderedMessageIds: string[] = [];

    const stepSummaryRows = this.db.all<{ summary: string | null }>(
      `SELECT summary FROM run_steps
       WHERE run_id = ? AND status = 'succeeded'
       ORDER BY sequence ASC`,
      [runId],
    );
    for (const row of stepSummaryRows) {
      const summary = parseRunStepSummary(row.summary);
      const messageId = summary?.messageId;
      if (typeof messageId === 'string' && !messageIdSet.has(messageId)) {
        messageIdSet.add(messageId);
        orderedMessageIds.push(messageId);
      }
    }

    if (orderedMessageIds.length === 0) {
      const eventRows = this.db.all<{ payload: string }>(
        `SELECT payload FROM run_events
         WHERE run_id = ? AND type = 'message.created'
         ORDER BY sequence ASC`,
        [runId],
      );
      for (const row of eventRows) {
        try {
          const parsed = JSON.parse(row.payload) as { messageId?: unknown };
          if (
            typeof parsed.messageId === 'string' &&
            !messageIdSet.has(parsed.messageId)
          ) {
            messageIdSet.add(parsed.messageId);
            orderedMessageIds.push(parsed.messageId);
          }
        } catch {
          // Ignore malformed event payloads
        }
      }
    }

    let output: string | null = null;
    let outputMessageId: string | null = null;

    if (operation === 'compaction') {
      if (run.status === 'succeeded' && run.chat_id) {
        const chatRow = this.db.get<{ context_summary: string | null }>(
          'SELECT context_summary FROM chats WHERE id = ?',
          [run.chat_id],
        );
        output = chatRow?.context_summary ?? null;
      }
    } else if (orderedMessageIds.length > 0) {
      // For both single-agent runs (1 message) and team runs (N member turns),
      // the primary output is the last assistant message produced by the run.
      const lastMessageId = orderedMessageIds[orderedMessageIds.length - 1];
      const msgRow = this.db.get<{ id: string; content: string }>(
        'SELECT id, content FROM messages WHERE id = ?',
        [lastMessageId],
      );
      if (msgRow) {
        output = msgRow.content;
        outputMessageId = msgRow.id;
      }
    }

    return {
      runId: run.id,
      status: run.status,
      target: {
        type: run.target_type,
        id: run.target_id,
      },
      operation,
      chatId: run.chat_id ?? null,
      available: output !== null,
      output,
      outputMessageId,
      messageIds: orderedMessageIds,
      artifactIds,
      errorCode: run.error_code ?? null,
      errorMessage: run.error_message ?? null,
      completedAt: run.ended_at ?? null,
    };
  }

  /**
   * Lists every agent that produced at least one step in the run, together with
   * what each did (step counts, step types, measured tokens, and team role when
   * applicable). Follows standard collection conventions.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  listParticipants(
    runId: string,
    query: Partial<ListRunParticipantsQueryDto> = {},
  ): PaginatedResponse<RunParticipantResponseDto> {
    const run = this.requireRun(runId);

    const teamJoinSql =
      run.target_type === 'team'
        ? 'LEFT JOIN team_members tm ON tm.team_id = ? AND tm.agent_id = s.agent_id'
        : '';
    const roleSelectSql =
      run.target_type === 'team' ? 'MAX(tm.role) AS role' : 'NULL AS role';
    const baseParams: unknown[] =
      run.target_type === 'team' ? [run.target_id, runId] : [runId];

    const total =
      this.db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM (
           SELECT s.agent_id
           FROM run_steps s
           WHERE s.run_id = ? AND s.agent_id IS NOT NULL
           GROUP BY s.agent_id
         )`,
        [runId],
      )?.total ?? 0;

    const sqlFragment = buildPaginationSqlFragment({
      query: {
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
        sort: query.sort,
        order: query.order,
      },
      allowedSortColumns: ALLOWED_RUN_PARTICIPANT_SORT_COLUMNS,
      defaultSortKey: 'firstStepSequence',
      defaultOrder: 'asc',
      tiebreakerColumn: 'agent_id',
    });

    const rows = this.db.all<{
      readonly agent_id: string | null;
      readonly agent_name: string | null;
      readonly role: string | null;
      readonly step_count: number;
      readonly completed_step_count: number;
      readonly failed_step_count: number;
      readonly step_types_csv: string | null;
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly first_step_sequence: number;
      readonly first_started_at: string;
      readonly last_ended_at: string | null;
    }>(
      `SELECT * FROM (
         SELECT
           s.agent_id                                                    AS agent_id,
           a.name                                                        AS agent_name,
           ${roleSelectSql},
           COUNT(*)                                                      AS step_count,
           COUNT(CASE WHEN s.status = 'succeeded' THEN 1 END)            AS completed_step_count,
           COUNT(CASE WHEN s.status = 'failed' THEN 1 END)               AS failed_step_count,
           GROUP_CONCAT(DISTINCT s.type)                                 AS step_types_csv,
           COALESCE(SUM(s.input_tokens), 0)                              AS input_tokens,
           COALESCE(SUM(s.output_tokens), 0)                             AS output_tokens,
           MIN(s.sequence)                                               AS first_step_sequence,
           MIN(s.started_at)                                             AS first_started_at,
           MAX(s.ended_at)                                               AS last_ended_at
         FROM run_steps s
         LEFT JOIN agents a ON a.id = s.agent_id
         ${teamJoinSql}
         WHERE s.run_id = ? AND s.agent_id IS NOT NULL
         GROUP BY s.agent_id
       )
       ${sqlFragment.clauseSql}`,
      [...baseParams, ...sqlFragment.params],
    );

    const items: RunParticipantResponseDto[] = rows.map((row) => {
      const inputTokens = Math.round(Number(row.input_tokens ?? 0));
      const outputTokens = Math.round(Number(row.output_tokens ?? 0));
      const stepTypes = row.step_types_csv
        ? (row.step_types_csv.split(',').filter(Boolean) as RunStepType[])
        : [];
      return {
        agentId: row.agent_id,
        agentName: row.agent_name ?? null,
        role: row.role ?? null,
        stepCount: Number(row.step_count),
        completedStepCount: Number(row.completed_step_count),
        failedStepCount: Number(row.failed_step_count),
        stepTypes,
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        firstStepSequence: Number(row.first_step_sequence),
        firstStartedAt: row.first_started_at,
        lastEndedAt: row.last_ended_at ?? null,
      };
    });

    return createPaginatedResponse(
      items,
      total,
      sqlFragment.params[0],
      sqlFragment.params[1],
    );
  }

  /**
   * Lists artifacts produced during the specified run (`artifacts.run_id`),
   * omitting inline content from list items in line with `GET /artifacts`.
   *
   * @throws NotFoundException (`404 RUN_NOT_FOUND`) when the run does not exist.
   */
  listArtifacts(
    runId: string,
    query: Partial<ListRunArtifactsQueryDto> = {},
  ): PaginatedResponse<ArtifactResponseDto> {
    this.requireRun(runId);

    const conditions: string[] = ['a.run_id = ?'];
    const filterParams: unknown[] = [runId];

    if (query.agentId !== undefined) {
      if (query.agentId === 'null' || query.agentId === '') {
        conditions.push('a.agent_id IS NULL');
      } else {
        conditions.push('a.agent_id = ?');
        filterParams.push(query.agentId);
      }
    }

    if (query.type !== undefined && query.type.trim() !== '') {
      conditions.push('a.type = ?');
      filterParams.push(query.type.trim());
    }

    const titleSearch = query.title ?? query.search;
    if (titleSearch !== undefined && titleSearch.trim() !== '') {
      conditions.push("a.title LIKE ? ESCAPE '\\'");
      filterParams.push(`%${escapeLikePattern(titleSearch.trim())}%`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const total =
      this.db.get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM artifacts a ${whereClause}`,
        filterParams,
      )?.total ?? 0;

    const sqlFragment = buildPaginationSqlFragment({
      query: {
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
        sort: query.sort,
        order: query.order,
      },
      allowedSortColumns: ALLOWED_ARTIFACT_SORT_COLUMNS,
      defaultSortKey: 'createdAt',
      defaultOrder: 'desc',
      tiebreakerColumn: 'a.id',
    });

    const rows = this.db.all<ArtifactRow>(
      `SELECT a.id, a.project_id, a.chat_id, a.agent_id, a.run_id, a.title, a.type, a.mime_type, NULL as content, a.file_path, a.version, a.created_at, a.updated_at
       FROM artifacts a ${whereClause} ${sqlFragment.clauseSql}`,
      [...filterParams, ...sqlFragment.params],
    );

    const items = rows.map((row) =>
      mapArtifactRowToResponse(row, { includeContent: false }),
    );
    return createPaginatedResponse(
      items,
      total,
      sqlFragment.params[0],
      sqlFragment.params[1],
    );
  }

  private requireRun(runId: string): RunRow {
    const run = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', [runId]);
    if (!run) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: `Run with ID "${runId}" not found`,
      });
    }
    return run;
  }
}
