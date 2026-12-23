import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../common/identifiers/index.js';
import type { PaginatedResponse } from '../../common/pagination/paginated-response.dto.js';
import {
  CreateSubtaskDto,
  CreateTaskDto,
  ListSubtasksQueryDto,
  ListTaskDependenciesQueryDto,
  ListTasksQueryDto,
  PaginatedTasksResponseDto,
  SetTaskDependenciesDto,
  TaskResponseDto,
  TaskResultResponseDto,
  UpdateTaskDto,
} from './dto/index.js';
import { TasksService } from './tasks.service.js';

/**
 * Controller exposing the Tasks work graph API (#487).
 *
 * Routes:
 * - `GET /api/v1/tasks`: List tasks with pagination, sorting, and filters.
 * - `POST /api/v1/tasks`: Create a task (optionally under a parent or run).
 * - `GET /api/v1/tasks/:taskId`: Retrieve a single task with derived status and counts.
 * - `PATCH /api/v1/tasks/:taskId`: Partially update a task (with parent cycle & cap checks).
 * - `DELETE /api/v1/tasks/:taskId`: Delete a task and cascade to subtasks & dependencies.
 * - `GET /api/v1/tasks/:taskId/subtasks`: List direct subtasks of a task.
 * - `POST /api/v1/tasks/:taskId/subtasks`: Create a subtask under a parent task.
 * - `GET /api/v1/tasks/:taskId/dependencies`: List tasks that this task depends on.
 * - `PUT /api/v1/tasks/:taskId/dependencies`: Replace dependencies atomically (rejecting cycles).
 * - `GET /api/v1/tasks/:taskId/result`: Retrieve a task's compact JSON result projection.
 */
@ApiTags('tasks')
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  /** `GET /tasks` — paginated collection of tasks. */
  @Get()
  @ApiOperation({
    summary: 'List tasks',
    description:
      'Returns a paginated collection of tasks with allow-listed sorting and filters for status (including derived "blocked" and unblocked "pending"), runId, assignedAgentId, parentTaskId, and title search.',
  })
  @ApiOkResponse({
    description: 'Paginated collection of tasks',
    type: PaginatedTasksResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid pagination, sort, or filter query parameter',
    type: ApiErrorResponseDto,
  })
  findAll(
    @Query() query: ListTasksQueryDto,
  ): PaginatedResponse<TaskResponseDto> {
    return this.tasksService.findAll(query);
  }

  /** `POST /tasks` — create a task. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a task',
    description:
      'Creates a new task in pending status. May optionally attach to a run, parent task, or agent. Enforces configurable subtask depth and breadth caps when parentTaskId is supplied, and caps result JSON at 64 KiB.',
  })
  @ApiCreatedResponse({
    description: 'Task created successfully',
    type: TaskResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created task',
        schema: {
          type: 'string',
          example: '/api/v1/tasks/018f3a9e-0000-7000-8000-000000000101',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Validation failed or result exceeds 64 KiB',
    type: ApiErrorResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Referenced run, agent, or parent task does not exist, or depth/breadth cap exceeded',
    type: ApiErrorResponseDto,
  })
  create(
    @Body() dto: CreateTaskDto,
    @Res({ passthrough: true }) res: Response,
  ): TaskResponseDto {
    const created = this.tasksService.create(dto);
    res.setHeader('Location', `/api/v1/tasks/${created.id}`);
    return created;
  }

  /** `GET /tasks/:taskId` — retrieve a single task. */
  @Get(':taskId')
  @ApiOperation({
    summary: 'Retrieve a task',
    description:
      'Returns a task with its effective status (deriving "blocked" when pending with unmet dependencies), subtask count, dependency counts, and compact JSON result.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'The requested task resource',
    type: TaskResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed task identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  findOne(@Param('taskId', ParseUuidV7Pipe) taskId: string): TaskResponseDto {
    return this.tasksService.findOne(taskId);
  }

  /** `PATCH /tasks/:taskId` — partially update a task. */
  @Patch(':taskId')
  @ApiOperation({
    summary: 'Update a task',
    description:
      'Partially updates a task. Rejects writing status="blocked" directly (derived from unmet dependencies), rejects reparenting that would create a parent cycle or violate depth/breadth caps, and enforces the 64 KiB result cap.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'The updated task resource',
    type: TaskResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed taskId, validation error, or result exceeds 64 KiB',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Referenced entity missing, derived status written, parent cycle detected, or depth/breadth cap exceeded',
    type: ApiErrorResponseDto,
  })
  update(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
    @Body() dto: UpdateTaskDto,
  ): TaskResponseDto {
    return this.tasksService.update(taskId, dto);
  }

  /** `DELETE /tasks/:taskId` — delete a task and cascade to subtasks & dependencies. */
  @Delete(':taskId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a task',
    description:
      'Permanently deletes a task along with all descendant subtasks (ON DELETE CASCADE) and all incident task_dependencies rows on both sides, leaving no dangling dependency edges.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiNoContentResponse({
    description: 'Task deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed task identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  remove(@Param('taskId', ParseUuidV7Pipe) taskId: string): void {
    this.tasksService.remove(taskId);
  }

  /** `GET /tasks/:taskId/subtasks` — paginated list of direct subtasks. */
  @Get(':taskId/subtasks')
  @ApiOperation({
    summary: 'List subtasks of a task',
    description:
      'Returns a paginated collection of direct child subtasks beneath the specified parent task.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Parent task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of direct subtasks',
    type: PaginatedTasksResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed taskId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Parent task not found',
    type: ApiErrorResponseDto,
  })
  listSubtasks(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
    @Query() query: ListSubtasksQueryDto,
  ): PaginatedResponse<TaskResponseDto> {
    return this.tasksService.listSubtasks(taskId, query);
  }

  /** `POST /tasks/:taskId/subtasks` — create a direct subtask under a task. */
  @Post(':taskId/subtasks')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a subtask',
    description:
      'Creates a direct child subtask beneath the specified parent task, inheriting the parent’s runId when omitted. Enforces configured depth and breadth caps and returns 422 when either limit is exceeded.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Parent task identifier (UUIDv7)',
  })
  @ApiCreatedResponse({
    description: 'Subtask created successfully',
    type: TaskResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created subtask',
        schema: {
          type: 'string',
          example: '/api/v1/tasks/018f3a9e-0000-7000-8000-000000000102',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Malformed taskId, validation failure, or result exceeds 64 KiB',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Parent task not found',
    type: ApiErrorResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Subtask depth/breadth cap exceeded or referenced run/agent does not exist',
    type: ApiErrorResponseDto,
  })
  createSubtask(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
    @Body() dto: CreateSubtaskDto,
    @Res({ passthrough: true }) res: Response,
  ): TaskResponseDto {
    const created = this.tasksService.createSubtask(taskId, dto);
    res.setHeader('Location', `/api/v1/tasks/${created.id}`);
    return created;
  }

  /** `GET /tasks/:taskId/dependencies` — paginated list of prerequisite tasks. */
  @Get(':taskId/dependencies')
  @ApiOperation({
    summary: 'List task dependencies',
    description:
      'Returns a paginated collection of prerequisite tasks that this task directly depends on.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Paginated collection of prerequisite tasks',
    type: PaginatedTasksResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed taskId or invalid query parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  listDependencies(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
    @Query() query: ListTaskDependenciesQueryDto,
  ): PaginatedResponse<TaskResponseDto> {
    return this.tasksService.listDependencies(taskId, query);
  }

  /** `PUT /tasks/:taskId/dependencies` — replace dependencies atomically with cycle checks. */
  @Put(':taskId/dependencies')
  @ApiOperation({
    summary: 'Replace task dependencies',
    description:
      'Atomically replaces the task’s dependency set inside a single write transaction. Rejects missing target tasks (422 DEPENDENCY_TASK_NOT_FOUND) and any direct or transitive cycle (422 TASK_DEPENDENCY_CYCLE) naming the offending path.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Updated collection of prerequisite tasks',
    type: PaginatedTasksResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed taskId or invalid dependency array',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Referenced dependency task does not exist or edge creates a direct/transitive cycle',
    type: ApiErrorResponseDto,
  })
  setDependencies(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
    @Body() dto: SetTaskDependenciesDto,
  ): PaginatedResponse<TaskResponseDto> {
    return this.tasksService.setDependencies(taskId, dto);
  }

  /** `GET /tasks/:taskId/result` — compact result projection for a task. */
  @Get(':taskId/result')
  @ApiOperation({
    summary: 'Retrieve task result',
    description:
      'Returns the task’s compact JSON result, availability flag, effective status, and any error message.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier (UUIDv7)',
  })
  @ApiOkResponse({
    description: 'Task result projection',
    type: TaskResultResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed task identifier (must be a UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
    type: ApiErrorResponseDto,
  })
  getResult(
    @Param('taskId', ParseUuidV7Pipe) taskId: string,
  ): TaskResultResponseDto {
    return this.tasksService.getResult(taskId);
  }
}
