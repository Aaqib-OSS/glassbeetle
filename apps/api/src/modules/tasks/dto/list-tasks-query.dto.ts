import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { IsUuidV7OrNullLiteral } from '../../../common/identifiers/index.js';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import { TASK_STATUSES, type TaskStatus } from '../tasks.types.js';

/** Query parameters for `GET /api/v1/tasks`. */
export class ListTasksQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Filter by effective task status (including derived "blocked" and unblocked "pending")',
    enum: TASK_STATUSES,
  })
  @IsOptional()
  @IsIn(TASK_STATUSES, {
    message: `status must be one of: ${TASK_STATUSES.join(', ')}`,
  })
  status?: TaskStatus;

  @ApiPropertyOptional({
    description:
      'Filter by associated run ID (UUIDv7), or "null" for tasks not attached to any run',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  runId?: string;

  @ApiPropertyOptional({
    description:
      'Filter by assigned agent ID (UUIDv7), or "null" for unassigned tasks',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  assignedAgentId?: string;

  @ApiPropertyOptional({
    description:
      'Filter by parent task ID (UUIDv7), or "null" to list only root tasks',
    example: 'null',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  parentTaskId?: string;

  @ApiPropertyOptional({
    description:
      'Substring search matching task title. Case-insensitive ASCII; `%` and `_` match literally.',
    example: 'migration',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Alias for search substring matching task title.',
    example: 'migration',
  })
  @IsOptional()
  @IsString()
  title?: string;
}

/** Query parameters for `GET /api/v1/runs/:runId/tasks`. */
export class ListRunTasksQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by effective task status',
    enum: TASK_STATUSES,
  })
  @IsOptional()
  @IsIn(TASK_STATUSES, {
    message: `status must be one of: ${TASK_STATUSES.join(', ')}`,
  })
  status?: TaskStatus;

  @ApiPropertyOptional({
    description:
      'Filter by assigned agent ID (UUIDv7), or "null" for unassigned tasks',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  assignedAgentId?: string;

  @ApiPropertyOptional({
    description:
      'Filter by parent task ID (UUIDv7), or "null" to list only root tasks for this run',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  parentTaskId?: string;

  @ApiPropertyOptional({
    description: 'Substring search matching task title.',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Alias for search substring matching task title.',
  })
  @IsOptional()
  @IsString()
  title?: string;
}

/** Query parameters for `GET /api/v1/tasks/:taskId/subtasks`. */
export class ListSubtasksQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter subtasks by effective status',
    enum: TASK_STATUSES,
  })
  @IsOptional()
  @IsIn(TASK_STATUSES, {
    message: `status must be one of: ${TASK_STATUSES.join(', ')}`,
  })
  status?: TaskStatus;

  @ApiPropertyOptional({
    description:
      'Filter subtasks by assigned agent ID (UUIDv7), or "null" for unassigned subtasks',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  assignedAgentId?: string;

  @ApiPropertyOptional({
    description: 'Substring search matching subtask title.',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Alias for search substring matching subtask title.',
  })
  @IsOptional()
  @IsString()
  title?: string;
}

/** Query parameters for `GET /api/v1/tasks/:taskId/dependencies`. */
export class ListTaskDependenciesQueryDto extends PaginationQueryDto {}
