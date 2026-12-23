import { ApiProperty } from '@nestjs/swagger';
import { TASK_STATUSES, type TaskStatus } from '../tasks.types.js';

/**
 * Public API representation of a persisted task node in the work graph.
 */
export class TaskResponseDto {
  @ApiProperty({
    description: 'Unique task identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000101',
  })
  readonly id!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Optional identifier of the run executing this task (null when planned ahead of a run or after run deletion)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly runId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Optional parent task identifier for subtasks, or null for root tasks',
    example: null,
  })
  readonly parentTaskId!: string | null;

  @ApiProperty({
    description: 'Short, human-readable title of the task',
    example: 'Implement cycle detection for task dependencies',
  })
  readonly title!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Detailed instructions or acceptance notes for the task',
    example:
      'Reject direct and transitive dependency cycles inside the write transaction.',
  })
  readonly description!: string | null;

  @ApiProperty({
    description:
      'Effective task status. Derived as "blocked" when the task is pending and has at least one dependency whose status is not "completed".',
    enum: TASK_STATUSES,
    example: 'pending',
  })
  readonly status!: TaskStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Identifier of the agent assigned to perform this task',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  readonly assignedAgentId!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Identifier of the agent that created this task, if any',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  readonly createdByAgentId!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'Compact JSON outcome produced by this task (capped at 64 KiB; store larger outputs as artifacts)',
    example: { summary: 'All checks passed', artifactIds: [] },
  })
  readonly result!: unknown;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Failure description if the task failed, otherwise null',
    example: null,
  })
  readonly errorMessage!: string | null;

  @ApiProperty({
    type: 'integer',
    description: 'Number of direct child subtasks under this task',
    example: 2,
  })
  readonly subtaskCount!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Total number of tasks this task depends on',
    example: 1,
  })
  readonly dependencyCount!: number;

  @ApiProperty({
    type: 'integer',
    description:
      'Number of dependencies that have not yet reached "completed" status',
    example: 1,
  })
  readonly unmetDependencyCount!: number;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the task was created',
    example: '2026-12-23T14:00:00.000Z',
  })
  readonly createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the task was last updated',
    example: '2026-12-23T14:00:00.000Z',
  })
  readonly updatedAt!: string;
}

/** Paginated collection response for task list endpoints. */
export class PaginatedTasksResponseDto {
  @ApiProperty({
    description: 'Tasks matching the query for the current page',
    type: [TaskResponseDto],
  })
  readonly items!: TaskResponseDto[];

  @ApiProperty({
    type: 'integer',
    description: 'Total number of matching tasks',
    example: 4,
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

/**
 * Compact result projection for `GET /api/v1/tasks/:taskId/result`.
 */
export class TaskResultResponseDto {
  @ApiProperty({
    description: 'Unique task identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000101',
  })
  readonly taskId!: string;

  @ApiProperty({
    description: 'Current effective status of the task',
    enum: TASK_STATUSES,
    example: 'completed',
  })
  readonly status!: TaskStatus;

  @ApiProperty({
    description: 'Whether a non-null JSON result is recorded on the task',
    example: true,
  })
  readonly available!: boolean;

  @ApiProperty({
    nullable: true,
    description:
      'Compact JSON outcome recorded on the task (capped at 64 KiB), or null when unavailable',
    example: { summary: 'Done' },
  })
  readonly result!: unknown;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Failure description if the task failed, otherwise null',
    example: null,
  })
  readonly errorMessage!: string | null;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp of the last task update',
    example: '2026-12-23T14:05:00.000Z',
  })
  readonly updatedAt!: string;
}
