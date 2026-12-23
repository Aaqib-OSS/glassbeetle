import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { IsUuidV7OrNullLiteral } from '../../../common/identifiers/index.js';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import {
  RUN_STEP_STATUSES,
  RUN_STEP_TYPES,
  type RunStepStatus,
  type RunStepType,
} from '../run-steps.types.js';
import {
  RUN_OPERATIONS,
  RUN_STATUSES,
  type RunOperation,
  type RunStatus,
} from '../runs.types.js';
import { RunTargetDto } from './create-run.dto.js';

/**
 * Honesty classification for aggregated monetary cost on a run.
 *
 * - `none`: Zero `usage_events` rows were recorded for the run (no provider
 *   calls incurred spend; `costUsd` is `0`).
 * - `known`: Every usage event carried an explicit `cost_usd` (including `0`
 *   for free local providers); `costUsd` is the exact sum.
 * - `partial`: Some events carried a known `cost_usd` and others were `NULL`;
 *   `costUsd` is the known subtotal only, and `unknownCostEventCount` tells
 *   callers how many events were unpriced.
 * - `unknown`: At least one usage event was recorded, and every one had a
 *   `NULL` `cost_usd`; `costUsd` is `null` rather than misleadingly reporting
 *   `0.00`.
 */
export const RUN_COST_STATUSES = [
  'none',
  'known',
  'partial',
  'unknown',
] as const;

/** Cost availability state for a run or breakdown group. */
export type RunCostStatus = (typeof RUN_COST_STATUSES)[number];

/**
 * Public API representation of one persisted step inside a run (`run_steps`).
 *
 * Nested steps carry `parentStepId` so clients can reconstruct an execution
 * tree; the API always returns a flat, deterministically ordered list rather
 * than a pre-built tree.
 */
export class RunStepResponseDto {
  @ApiProperty({
    description: 'Unique step identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000050',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'Identifier of the owning run (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly runId!: string;

  @ApiProperty({
    type: 'integer',
    description: 'Monotonic 1-based sequence number of the step within the run',
    example: 1,
  })
  readonly sequence!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Optional parent step identifier when this step is nested under another step, or null for root steps',
    example: null,
  })
  readonly parentStepId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Identifier of the agent that executed this step, or null if unassigned or deleted',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  readonly agentId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Identifier of the model used by this step, or null if not applicable or deleted',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  readonly modelId!: string | null;

  @ApiProperty({
    description: 'Unit-of-work discriminator for this step',
    enum: RUN_STEP_TYPES,
    example: 'completion',
  })
  readonly type!: RunStepType;

  @ApiProperty({
    description: 'Lifecycle state of the step',
    enum: RUN_STEP_STATUSES,
    example: 'succeeded',
  })
  readonly status!: RunStepStatus;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the step began',
    example: '2026-12-23T11:00:00.100Z',
  })
  readonly startedAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'ISO-8601 UTC timestamp when the step finished, or null while still running',
    example: '2026-12-23T11:00:01.420Z',
  })
  readonly endedAt!: string | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description:
      'Elapsed duration in milliseconds between startedAt and endedAt, or null while running',
    example: 1320,
  })
  readonly durationMs!: number | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Input tokens reported for this step, or null if unmeasured',
    example: 120,
  })
  readonly inputTokens!: number | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Output tokens reported for this step, or null if unmeasured',
    example: 48,
  })
  readonly outputTokens!: number | null;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description:
      'Combined input + output tokens for this step, or null when both are unmeasured',
    example: 168,
  })
  readonly totalTokens!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Recorded monetary cost in US dollars for this step, or null when unpriced/unknown',
    example: null,
  })
  readonly costUsd!: number | null;

  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'Compact JSON summary of the step (e.g. messageId, chatId, modelIdentifier, finishReason, errorCode)',
    example: {
      chatId: '018f3a9e-0000-7000-8000-000000000003',
      messageId: '018f3a9e-0000-7000-8000-000000000099',
      modelIdentifier: 'gpt-4o',
    },
  })
  readonly summary!: Record<string, unknown> | null;

  @ApiProperty({
    description: 'ISO-8601 UTC creation timestamp',
    example: '2026-12-23T11:00:00.100Z',
  })
  readonly createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC last update timestamp',
    example: '2026-12-23T11:00:01.420Z',
  })
  readonly updatedAt!: string;
}

/** Paginated collection response for `GET /api/v1/runs/:runId/steps`. */
export class PaginatedRunStepsResponseDto {
  @ApiProperty({
    description: 'Steps matching the query for the current page',
    type: [RunStepResponseDto],
  })
  readonly items!: RunStepResponseDto[];

  @ApiProperty({
    type: 'integer',
    description: 'Total number of matching steps for this run',
    example: 3,
  })
  readonly total!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Maximum items per page',
    example: 50,
  })
  readonly limit!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Zero-based pagination offset',
    example: 0,
  })
  readonly offset!: number;
}

/** Query parameters for `GET /api/v1/runs/:runId/steps`. */
export class ListRunStepsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter steps by lifecycle status',
    enum: RUN_STEP_STATUSES,
  })
  @IsOptional()
  @IsIn(RUN_STEP_STATUSES, {
    message: `status must be one of: ${RUN_STEP_STATUSES.join(', ')}`,
  })
  status?: RunStepStatus;

  @ApiPropertyOptional({
    description: 'Filter steps by step type',
    enum: RUN_STEP_TYPES,
  })
  @IsOptional()
  @IsIn(RUN_STEP_TYPES, {
    message: `type must be one of: ${RUN_STEP_TYPES.join(', ')}`,
  })
  type?: RunStepType;

  @ApiPropertyOptional({
    description:
      'Filter steps by executing agent ID (UUIDv7), or "null" for unassigned steps',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  agentId?: string;

  @ApiPropertyOptional({
    description:
      'Filter steps by parent step ID (UUIDv7), or "null" for top-level root steps',
    example: 'null',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  parentStepId?: string;
}

/** Aggregated token and monetary cost metrics derived from `usage_events`. */
export class RunUsageMetricsDto {
  @ApiProperty({
    type: 'integer',
    description: 'Total measured input tokens',
    example: 420,
  })
  readonly inputTokens!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Total measured output tokens',
    example: 185,
  })
  readonly outputTokens!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Combined total measured tokens (input + output)',
    example: 605,
  })
  readonly totalTokens!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Aggregated monetary cost in US dollars. Returns null (never 0.00) when calls were recorded but every call had an unknown/null cost; returns 0 when no calls were recorded or all calls were explicitly priced at 0; returns the known subtotal when costStatus is "partial".',
    example: 0.0042,
  })
  readonly costUsd!: number | null;

  @ApiProperty({
    description:
      'Distinguishes zero calls ("none"), fully priced ("known"), partially priced ("partial"), and unpriced calls ("unknown")',
    enum: RUN_COST_STATUSES,
    example: 'known',
  })
  readonly costStatus!: RunCostStatus;

  @ApiProperty({
    type: 'integer',
    description: 'Number of usage_events rows included in this aggregation',
    example: 2,
  })
  readonly eventCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Number of usage_events rows with an explicit non-null cost',
    example: 2,
  })
  readonly pricedEventCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Number of usage_events rows whose cost_usd was null',
    example: 0,
  })
  readonly unknownCostEventCount!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'Number of usage_events rows whose input_tokens or output_tokens was null',
    example: 0,
  })
  readonly unknownTokensEventCount!: number;
}

/** Per-agent usage breakdown entry for `GET /api/v1/runs/:runId/usage`. */
export class RunUsageByAgentDto extends RunUsageMetricsDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Agent identifier, or null when the event had no agent or the agent was deleted',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  readonly agentId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Current display name of the agent, or null if deleted',
    example: 'Architect',
  })
  readonly agentName!: string | null;
}

/** Per-model usage breakdown entry for `GET /api/v1/runs/:runId/usage`. */
export class RunUsageByModelDto extends RunUsageMetricsDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Model identifier, or null when the event had no model or the model was deleted',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  readonly modelId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Provider-specific model slug, or null if model was deleted',
    example: 'gpt-4o',
  })
  readonly modelIdentifier!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Human-readable model display name, or null if deleted',
    example: 'GPT-4o',
  })
  readonly displayName!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Provider identifier associated with this model/event',
    example: '018f3a9e-0000-7000-8000-000000000003',
  })
  readonly providerId!: string | null;
}

/**
 * Aggregated usage report for `GET /api/v1/runs/:runId/usage`.
 *
 * Computed directly from `usage_events WHERE run_id = :runId` so run usage
 * always reconciles with workspace analytics and spending without a second
 * accounting path.
 */
export class RunUsageResponseDto {
  @ApiProperty({
    description: 'Identifier of the inspected run (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly runId!: string;

  @ApiProperty({
    description: 'Overall token and cost totals across the entire run',
    type: RunUsageMetricsDto,
  })
  readonly totals!: RunUsageMetricsDto;

  @ApiProperty({
    description: 'Usage breakdown grouped per agent',
    type: [RunUsageByAgentDto],
  })
  readonly byAgent!: RunUsageByAgentDto[];

  @ApiProperty({
    description: 'Usage breakdown grouped per model',
    type: [RunUsageByModelDto],
  })
  readonly byModel!: RunUsageByModelDto[];
}

/**
 * Compact result summary for `GET /api/v1/runs/:runId/result`.
 *
 * ## Result Semantics by Target Type
 * - **`agent`**:
 *   - For `operation: 'completion'`: `output` is the assistant message text
 *     produced by the run (`outputMessageId` identifies that message, and
 *     `messageIds` lists the single produced message ID).
 *   - For `operation: 'compaction'`: `output` is the resulting chat
 *     `contextSummary` text (`outputMessageId` is `null`).
 * - **`team`**:
 *   - For `operation: 'completion'`: `output` is the final assistant turn's
 *     text content (the team's concluding answer), `outputMessageId` is that
 *     final message's ID, and `messageIds` lists every assistant message ID
 *     produced during this run in step order — keeping the payload small rather
 *     than duplicating the full transcript.
 *   - For `operation: 'compaction'`: `output` is the resulting chat
 *     `contextSummary` text.
 * - **Future targets (`swarm`, `workflow`)**:
 *   - `output` will carry the consolidated final answer and `artifactIds` the
 *     produced deliverables using the same envelope.
 *
 * While a run is still `queued` or `running`, or if it failed/cancelled before
 * producing output, `available` is `false` and `output` is `null`.
 */
export class RunResultResponseDto {
  @ApiProperty({
    description: 'Identifier of the inspected run (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly runId!: string;

  @ApiProperty({
    description: 'Current lifecycle status of the run',
    enum: RUN_STATUSES,
    example: 'succeeded',
  })
  readonly status!: RunStatus;

  @ApiProperty({
    description: 'Target entity executed by the run',
    type: RunTargetDto,
  })
  readonly target!: RunTargetDto;

  @ApiProperty({
    description: 'Operation performed by the run',
    enum: RUN_OPERATIONS,
    example: 'completion',
  })
  readonly operation!: RunOperation;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Associated chat identifier, if any',
    example: '018f3a9e-0000-7000-8000-000000000003',
  })
  readonly chatId!: string | null;

  @ApiProperty({
    description: 'Whether a primary output has been produced for this run',
    example: true,
  })
  readonly available!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Primary text output of the run (final assistant reply or compaction summary), or null if unavailable',
    example: 'All checks passed and the refactoring is complete.',
  })
  readonly output!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Identifier of the primary output assistant message, or null when not backed by a message',
    example: '018f3a9e-0000-7000-8000-000000000099',
  })
  readonly outputMessageId!: string | null;

  @ApiProperty({
    type: [String],
    description:
      'Ordered identifiers of assistant messages created during this run (references only, not the full transcript)',
    example: ['018f3a9e-0000-7000-8000-000000000099'],
  })
  readonly messageIds!: string[];

  @ApiProperty({
    type: [String],
    description: 'Identifiers of artifacts linked to this run',
    example: [],
  })
  readonly artifactIds!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Normalized error code if the run failed',
    example: null,
  })
  readonly errorCode!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Redacted error message if the run failed',
    example: null,
  })
  readonly errorMessage!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'ISO-8601 UTC timestamp when the run reached a terminal state',
    example: '2026-12-23T11:00:05.120Z',
  })
  readonly completedAt!: string | null;
}

/**
 * Summary of an agent that participated in a run (`GET /runs/:runId/participants`).
 */
export class RunParticipantResponseDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Identifier of the participating agent (UUIDv7), or null if the agent was deleted after executing steps',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  readonly agentId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Current display name of the agent, or null if deleted',
    example: 'Architect',
  })
  readonly agentName!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Role of the agent in the target team when applicable, otherwise null',
    example: 'reviewer',
  })
  readonly role!: string | null;

  @ApiProperty({
    type: 'integer',
    description:
      'Total number of steps executed by this participant in the run',
    example: 2,
  })
  readonly stepCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Number of steps that reached succeeded status',
    example: 2,
  })
  readonly completedStepCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Number of steps that reached failed status',
    example: 0,
  })
  readonly failedStepCount!: number;

  @ApiProperty({
    description: 'Distinct step types performed by this participant',
    enum: RUN_STEP_TYPES,
    isArray: true,
    example: ['completion'],
  })
  readonly stepTypes!: RunStepType[];

  @ApiProperty({
    type: 'integer',
    description: 'Sum of measured input tokens across this participant’s steps',
    example: 250,
  })
  readonly inputTokens!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'Sum of measured output tokens across this participant’s steps',
    example: 90,
  })
  readonly outputTokens!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Combined measured tokens across this participant’s steps',
    example: 340,
  })
  readonly totalTokens!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'Sequence number of the first step this participant executed in the run',
    example: 1,
  })
  readonly firstStepSequence!: number;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when this participant started its first step',
    example: '2026-12-23T11:00:00.100Z',
  })
  readonly firstStartedAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'ISO-8601 UTC timestamp when this participant finished its last step, or null if still active',
    example: '2026-12-23T11:00:02.400Z',
  })
  readonly lastEndedAt!: string | null;
}

/** Paginated collection response for `GET /api/v1/runs/:runId/participants`. */
export class PaginatedRunParticipantsResponseDto {
  @ApiProperty({
    description: 'Participating agents for the current page',
    type: [RunParticipantResponseDto],
  })
  readonly items!: RunParticipantResponseDto[];

  @ApiProperty({
    type: 'integer',
    description: 'Total number of distinct participants in this run',
    example: 2,
  })
  readonly total!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Maximum items per page',
    example: 50,
  })
  readonly limit!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Zero-based pagination offset',
    example: 0,
  })
  readonly offset!: number;
}

/** Query parameters for `GET /api/v1/runs/:runId/participants`. */
export class ListRunParticipantsQueryDto extends PaginationQueryDto {}

/** Query parameters for `GET /api/v1/runs/:runId/artifacts`. */
export class ListRunArtifactsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      "Filter by artifact classification type ('document', 'code', 'file', 'structured')",
    example: 'document',
  })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({
    description:
      'Filter by producing agent ID (UUIDv7), or "null" for unassigned artifacts',
    example: '018f3a9e-0000-7000-8000-000000000004',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  agentId?: string;

  @ApiPropertyOptional({
    description:
      'Substring search matching artifact title. Case-insensitive ASCII; `%` and `_` match literally.',
    example: 'report',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Alias for search substring matching artifact title.',
    example: 'report',
  })
  @IsOptional()
  @IsString()
  title?: string;
}
