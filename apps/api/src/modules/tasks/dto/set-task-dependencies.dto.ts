import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';
import { MAX_TASK_DEPENDENCIES } from '../tasks.types.js';

/**
 * Request payload for replacing a task's dependency set
 * (`PUT /api/v1/tasks/:taskId/dependencies`).
 *
 * Supplying an empty array clears all dependencies for the task. Duplicate IDs
 * are deduplicated automatically. Direct self-loops and transitive cycles are
 * rejected inside the write transaction with `422 TASK_DEPENDENCY_CYCLE`.
 */
export class SetTaskDependenciesDto {
  @ApiProperty({
    type: [String],
    description:
      'Complete set of task identifiers (UUIDv7) that this task depends on',
    example: ['018f3a9e-0000-7000-8000-000000000100'],
    maxItems: MAX_TASK_DEPENDENCIES,
  })
  @IsArray({ message: 'dependsOnTaskIds must be an array' })
  @ArrayMaxSize(MAX_TASK_DEPENDENCIES, {
    message: `dependsOnTaskIds must not exceed ${MAX_TASK_DEPENDENCIES} items`,
  })
  @IsUUID('7', {
    each: true,
    message: 'Every entry in dependsOnTaskIds must be a UUIDv7',
  })
  dependsOnTaskIds!: string[];
}
