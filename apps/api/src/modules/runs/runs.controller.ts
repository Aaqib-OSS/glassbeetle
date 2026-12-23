import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  type MessageEvent,
  Param,
  Post,
  Query,
  Res,
  Sse,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../common/identifiers/index.js';
import type { PaginatedResponse } from '../../common/pagination/paginated-response.dto.js';
import {
  PaginatedArtifactsResponseDto,
  type ArtifactResponseDto,
} from '../artifacts/dto/index.js';
import {
  CreateRunDto,
  ListRunArtifactsQueryDto,
  ListRunParticipantsQueryDto,
  ListRunsQueryDto,
  ListRunStepsQueryDto,
  PaginatedRunParticipantsResponseDto,
  PaginatedRunsResponseDto,
  PaginatedRunStepsResponseDto,
  RunEventDto,
  RunParticipantResponseDto,
  RunResponseDto,
  RunResultResponseDto,
  RunStepResponseDto,
  RunUsageResponseDto,
  StreamRunEventsQueryDto,
} from './dto/index.js';
import { RunEventsService } from './run-events.service.js';
import { RunInspectionService } from './run-inspection.service.js';
import { RunsService } from './runs.service.js';

/**
 * Controller exposing the persisted Runs API.
 *
 * A run represents an execution that outlives the HTTP request that started it,
 * allowing callers to launch work asynchronously (`202 Accepted`), poll or list
 * its status, request cooperative cancellation, and clean up finished records.
 *
 * Routes:
 * - `GET /api/v1/runs`: List runs with pagination, sorting, and filters.
 * - `POST /api/v1/runs`: Queue a new run and return `202 Accepted` immediately.
 * - `GET /api/v1/runs/:runId`: Retrieve a single run's current state and timestamps.
 * - `GET /api/v1/runs/:runId/events`: Replay persisted run events and follow live over SSE.
 * - `GET /api/v1/runs/:runId/steps`: List structured execution steps in order.
 * - `GET /api/v1/runs/:runId/steps/:stepId`: Retrieve a single step of a run.
 * - `GET /api/v1/runs/:runId/usage`: Aggregate token and cost usage from `usage_events`.
 * - `GET /api/v1/runs/:runId/result`: Retrieve the compact output and deliverable references.
 * - `GET /api/v1/runs/:runId/participants`: List agents that participated in the run.
 * - `GET /api/v1/runs/:runId/artifacts`: List artifacts produced during the run.
 * - `POST /api/v1/runs/:runId/cancel`: Request idempotent cancellation of a run.
 * - `DELETE /api/v1/runs/:runId`: Delete a finished run (`409` if still active).
 */
@ApiTags('runs')
@Controller('runs')
export class RunsController {
  constructor(
    private readonly runsService: RunsService,
    private readonly runEventsService: RunEventsService,
    private readonly runInspectionService: RunInspectionService,
  ) {}

  /**
   * `GET /runs` — paginated collection of persisted runs.
   */
  @Get()
  @ApiOperation({
    summary: 'List runs',
    description:
      'Returns a paginated collection of runs with offset/limit pagination, allow-listed sorting, and filters for status, targetType, targetId, projectId, and chatId.',
  })
  @ApiOkResponse({
    description: 'Paginated collection of runs',
    type: PaginatedRunsResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid pagination, sort, or filter query parameter',
    type: ApiErrorResponseDto,
  })
  async findAll(
    @Query() query: ListRunsQueryDto,
  ): Promise<PaginatedResponse<RunResponseDto>> {
    return this.runsService.findAll(query);
  }

  /**
   * `POST /runs` — enqueue a new run and return `202 Accepted` before work starts.
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a run',
    description:
      'Persists a new run in the queued state, schedules background execution after the response is sent, and returns 202 Accepted with a Location header pointing to the run resource.',
  })
  @ApiAcceptedResponse({
    description: 'Run accepted and queued for background execution',
    type: RunResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created run',
        schema: {
          type: 'string',
          example: '/api/v1/runs/018f3a9e-0000-7000-8000-000000000010',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Validation failed for the run payload',
    type: ApiErrorResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Referenced target agent/team, project, or chat does not exist or does not match the target',
    type: ApiErrorResponseDto,
  })
  async create(
    @Body() dto: CreateRunDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RunResponseDto> {
    const created = await this.runsService.create(dto);
    res.setHeader('Location', `/api/v1/runs/${created.id}`);
    return created;
  }

  /**
   * `GET /runs/:runId` — retrieve a single run by ID.
   */
  @Get(':runId')
  @ApiOperation({
    summary: 'Retrieve a run',
    description:
      'Returns the current state, target, input, timestamps, and any failure details for a persisted run.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'The requested run resource',
    type: RunResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed run identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  async findOne(
    @Param('runId', ParseUuidV7Pipe) runId: string,
  ): Promise<RunResponseDto> {
    return this.runsService.findOne(runId);
  }

  /**
   * `GET /runs/:runId/events` — replay persisted run events and follow live via SSE.
   */
  @Sse(':runId/events')
  @ApiProduces('text/event-stream')
  @ApiOperation({
    summary: 'Stream and replay run events',
    description:
      'Replays persisted events for the run in sequence order (starting from 1, or strictly after ?after=<sequence> / Last-Event-ID) and then follows live events over Server-Sent Events until the run reaches a terminal state.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiHeader({
    name: 'Last-Event-ID',
    required: false,
    description:
      'Last per-run sequence number received by the client; resumes strictly after it without gaps or duplicates.',
  })
  @ApiOkResponse({
    description: 'Server-Sent Events stream of persisted and live run events',
    type: RunEventDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId, after cursor, or Last-Event-ID header',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  streamEvents(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Query() query: StreamRunEventsQueryDto,
    @Headers('last-event-id') lastEventId?: string,
  ): Observable<MessageEvent> {
    return this.runEventsService.streamRunEvents(runId, {
      after: query.after,
      lastEventId,
    });
  }

  /**
   * `GET /runs/:runId/steps` — paginated collection of structured run steps.
   */
  @Get(':runId/steps')
  @ApiOperation({
    summary: 'List run steps',
    description:
      'Returns a paginated collection of execution steps recorded for the run in deterministic order (default sequence ASC). Nested steps report parentStepId so clients can draw the execution tree.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of run steps',
    type: PaginatedRunStepsResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  listSteps(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Query() query: ListRunStepsQueryDto,
  ): PaginatedResponse<RunStepResponseDto> {
    return this.runInspectionService.listSteps(runId, query);
  }

  /**
   * `GET /runs/:runId/steps/:stepId` — retrieve one step belonging to a run.
   */
  @Get(':runId/steps/:stepId')
  @ApiOperation({
    summary: 'Retrieve a run step',
    description:
      'Returns timing, token counts, cost, parent link, and structured summary for a single step within the run.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiParam({
    name: 'stepId',
    description: 'Unique step identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'The requested run step',
    type: RunStepResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId or stepId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run or step not found',
    type: ApiErrorResponseDto,
  })
  getStep(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Param('stepId', ParseUuidV7Pipe) stepId: string,
  ): RunStepResponseDto {
    return this.runInspectionService.getStep(runId, stepId);
  }

  /**
   * `GET /runs/:runId/usage` — token & cost aggregation from `usage_events`.
   */
  @Get(':runId/usage')
  @ApiOperation({
    summary: 'Inspect run usage',
    description:
      'Aggregates input, output, and total tokens and monetary cost from usage_events for this run (overall, per agent, and per model). Reports costUsd as null with costStatus "unknown" when calls were recorded without pricing rather than returning 0.00.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Aggregated usage totals and per-agent / per-model breakdowns',
    type: RunUsageResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed run identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  getUsage(
    @Param('runId', ParseUuidV7Pipe) runId: string,
  ): RunUsageResponseDto {
    return this.runInspectionService.getUsage(runId);
  }

  /**
   * `GET /runs/:runId/result` — compact output and deliverable references.
   */
  @Get(':runId/result')
  @ApiOperation({
    summary: 'Retrieve run result',
    description:
      'Returns the run’s compact output and references rather than the full transcript: the assistant reply for single-agent runs, the final turn reply plus ordered message IDs for team runs, or the updated context summary for compaction runs, along with produced artifact IDs.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Compact run result and deliverable references',
    type: RunResultResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed run identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  getResult(
    @Param('runId', ParseUuidV7Pipe) runId: string,
  ): RunResultResponseDto {
    return this.runInspectionService.getResult(runId);
  }

  /**
   * `GET /runs/:runId/participants` — paginated list of participating agents.
   */
  @Get(':runId/participants')
  @ApiOperation({
    summary: 'List run participants',
    description:
      'Returns a paginated collection of agents that executed at least one step during the run, with step counts, step types, measured tokens, and team role when applicable.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of participating agents',
    type: PaginatedRunParticipantsResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  listParticipants(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Query() query: ListRunParticipantsQueryDto,
  ): PaginatedResponse<RunParticipantResponseDto> {
    return this.runInspectionService.listParticipants(runId, query);
  }

  /**
   * `GET /runs/:runId/artifacts` — paginated list of artifacts produced by a run.
   */
  @Get(':runId/artifacts')
  @ApiOperation({
    summary: 'List run artifacts',
    description:
      'Returns a paginated collection of artifacts linked to this run (content omitted from list items, matching GET /artifacts). Artifacts survive deletion of their run with runId set to null.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of artifacts produced during the run',
    type: PaginatedArtifactsResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  listArtifacts(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Query() query: ListRunArtifactsQueryDto,
  ): PaginatedResponse<ArtifactResponseDto> {
    return this.runInspectionService.listArtifacts(runId, query);
  }

  /**
   * `POST /runs/:runId/cancel` — idempotently cancel a run.
   */
  @Post(':runId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a run',
    description:
      'Requests cooperative cancellation of an active run. Idempotent: cancelling a run that is already in a terminal state (succeeded, failed, or cancelled) is a no-op returning its current state.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Run state after processing the cancellation request',
    type: RunResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed run identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  async cancel(
    @Param('runId', ParseUuidV7Pipe) runId: string,
  ): Promise<RunResponseDto> {
    return this.runsService.cancel(runId);
  }

  /**
   * `DELETE /runs/:runId` — delete a finished run record.
   */
  @Delete(':runId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a run',
    description:
      'Permanently deletes a finished run record (succeeded, failed, or cancelled) along with its run_events and run_steps (ON DELETE CASCADE). Returns 409 Conflict if the run is still active (queued, running, or cancelling) — cancel it first. Any usage_events and artifacts referencing the run survive with run_id set to null.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiNoContentResponse({
    description: 'Run deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed run identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  @ApiConflictResponse({
    description: 'Run is still active; cancel it before deleting',
    type: ApiErrorResponseDto,
  })
  async remove(@Param('runId', ParseUuidV7Pipe) runId: string): Promise<void> {
    await this.runsService.remove(runId);
  }
}
