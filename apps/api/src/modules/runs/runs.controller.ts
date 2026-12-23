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
  CreateRunDto,
  ListRunsQueryDto,
  PaginatedRunsResponseDto,
  RunEventDto,
  RunResponseDto,
  StreamRunEventsQueryDto,
} from './dto/index.js';
import { RunEventsService } from './run-events.service.js';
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
 * - `POST /api/v1/runs/:runId/cancel`: Request idempotent cancellation of a run.
 * - `DELETE /api/v1/runs/:runId`: Delete a finished run (`409` if still active).
 */
@ApiTags('runs')
@Controller('runs')
export class RunsController {
  constructor(
    private readonly runsService: RunsService,
    private readonly runEventsService: RunEventsService,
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
      'Permanently deletes a finished run record (succeeded, failed, or cancelled). Returns 409 Conflict if the run is still active (queued, running, or cancelling) — cancel it first. Any usage_events referencing the run survive with run_id set to null.',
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
