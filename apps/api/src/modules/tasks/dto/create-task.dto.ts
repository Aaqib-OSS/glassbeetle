import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
} from '../tasks.types.js';

function trimIfString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Request payload for creating a task (`POST /api/v1/tasks`).
 */
export class CreateTaskDto {
  @ApiProperty({
    description: 'Short, human-readable title of the task',
    example: 'Design work graph schema',
    maxLength: MAX_TASK_TITLE_LENGTH,
  })
  @Transform(trimIfString)
  @IsString({ message: 'title must be a string' })
  @IsNotEmpty({ message: 'title must not be empty' })
  @MaxLength(MAX_TASK_TITLE_LENGTH, {
    message: `title must not exceed ${MAX_TASK_TITLE_LENGTH} characters`,
  })
  title!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional detailed task description or acceptance notes',
    example:
      'Create tasks and task_dependencies tables with cascade semantics.',
    maxLength: MAX_TASK_DESCRIPTION_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsString({ message: 'description must be a string' })
  @MaxLength(MAX_TASK_DESCRIPTION_LENGTH, {
    message: `description must not exceed ${MAX_TASK_DESCRIPTION_LENGTH} characters`,
  })
  description?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional run identifier to attach this task to (UUIDv7); omit or null to plan ahead of a run',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'runId must be a UUIDv7' })
  runId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional parent task identifier (UUIDv7) for creating a subtask',
    example: '018f3a9e-0000-7000-8000-000000000100',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'parentTaskId must be a UUIDv7' })
  parentTaskId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional identifier of the agent assigned to this task (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'assignedAgentId must be a UUIDv7' })
  assignedAgentId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional identifier of the agent that created this task (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'createdByAgentId must be a UUIDv7' })
  createdByAgentId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Optional initial JSON result payload (capped at 64 KiB; store larger outputs as artifacts)',
  })
  @IsOptional()
  result?: unknown;
}

/**
 * Request payload for creating a subtask (`POST /api/v1/tasks/:taskId/subtasks`).
 *
 * The parent task is determined from the `:taskId` path parameter. If `runId`
 * is omitted, the subtask inherits its parent's `runId`.
 */
export class CreateSubtaskDto {
  @ApiProperty({
    description: 'Short, human-readable title of the subtask',
    example: 'Write migration SQL',
    maxLength: MAX_TASK_TITLE_LENGTH,
  })
  @Transform(trimIfString)
  @IsString({ message: 'title must be a string' })
  @IsNotEmpty({ message: 'title must not be empty' })
  @MaxLength(MAX_TASK_TITLE_LENGTH, {
    message: `title must not exceed ${MAX_TASK_TITLE_LENGTH} characters`,
  })
  title!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional detailed subtask description',
    maxLength: MAX_TASK_DESCRIPTION_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsString({ message: 'description must be a string' })
  @MaxLength(MAX_TASK_DESCRIPTION_LENGTH, {
    message: `description must not exceed ${MAX_TASK_DESCRIPTION_LENGTH} characters`,
  })
  description?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional run identifier override (UUIDv7); defaults to the parent task’s runId when omitted',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'runId must be a UUIDv7' })
  runId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional identifier of the agent assigned to this subtask (UUIDv7)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'assignedAgentId must be a UUIDv7' })
  assignedAgentId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Optional identifier of the agent that created this subtask (UUIDv7)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'createdByAgentId must be a UUIDv7' })
  createdByAgentId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional initial JSON result payload (capped at 64 KiB)',
  })
  @IsOptional()
  result?: unknown;
}
