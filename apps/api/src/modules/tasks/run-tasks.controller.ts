import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../common/identifiers/index.js';
import type { PaginatedResponse } from '../../common/pagination/paginated-response.dto.js';
import {
  ListRunTasksQueryDto,
  PaginatedTasksResponseDto,
  TaskResponseDto,
} from './dto/index.js';
import { TasksService } from './tasks.service.js';

/**
 * Controller exposing the run-scoped task collection endpoint
 * (`GET /api/v1/runs/:runId/tasks`).
 *
 * Hosted inside `TasksModule` so `RunsModule` and `TasksModule` remain
 * decoupled without circular imports.
 */
@ApiTags('runs', 'tasks')
@Controller('runs')
export class RunTasksController {
  constructor(private readonly tasksService: TasksService) {}

  /** `GET /runs/:runId/tasks` — paginated list of tasks attached to a run. */
  @Get(':runId/tasks')
  @ApiOperation({
    summary: 'List tasks for a run',
    description:
      'Returns a paginated collection of work-graph tasks attached to the specified run, supporting status (including derived "blocked"), assignedAgentId, parentTaskId, and title filters.',
  })
  @ApiParam({
    name: 'runId',
    description: 'Unique run identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of tasks belonging to the run',
    type: PaginatedTasksResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed runId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Run not found',
    type: ApiErrorResponseDto,
  })
  listForRun(
    @Param('runId', ParseUuidV7Pipe) runId: string,
    @Query() query: ListRunTasksQueryDto,
  ): PaginatedResponse<TaskResponseDto> {
    return this.tasksService.findByRun(runId, query);
  }
}
