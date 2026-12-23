import {
  Controller,
  Headers,
  type MessageEvent,
  Query,
  Sse,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { RunEventDto, StreamEventsQueryDto } from './dto/index.js';
import { RunEventsService } from './run-events.service.js';

/**
 * Workspace-wide live Server-Sent Events stream (`GET /api/v1/events`).
 *
 * Exposes the same persisted run-event records as `GET /api/v1/runs/:runId/events`,
 * unfiltered across all runs by default and filterable by `type` and `runId`.
 */
@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(private readonly runEventsService: RunEventsService) {}

  /**
   * `GET /events` — live SSE feed of all run events across the workspace.
   */
  @Sse()
  @ApiProduces('text/event-stream')
  @ApiOperation({
    summary: 'Stream live workspace events',
    description:
      'Opens a Server-Sent Events stream emitting live run events across the workspace, optionally filtered by event type and/or runId. Supplying Last-Event-ID replays missed events before following live.',
  })
  @ApiHeader({
    name: 'Last-Event-ID',
    required: false,
    description:
      'Event UUIDv7 (or numeric sequence when filtered by runId) from which to resume without gaps or duplicates.',
  })
  @ApiOkResponse({
    description: 'Server-Sent Events stream of workspace run events',
    type: RunEventDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid query filter or malformed Last-Event-ID header',
    type: ApiErrorResponseDto,
  })
  streamAll(
    @Query() query: StreamEventsQueryDto,
    @Headers('last-event-id') lastEventId?: string,
  ): Observable<MessageEvent> {
    return this.runEventsService.streamWorkspaceEvents({
      type: query.type,
      runId: query.runId,
      lastEventId,
    });
  }
}
