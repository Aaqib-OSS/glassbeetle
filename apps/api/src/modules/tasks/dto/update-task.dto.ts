import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_ERROR_MESSAGE_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  TASK_STATUSES,
  type TaskStatus,
} from '../tasks.types.js';

function trimIfString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Request payload for partially updating a task (`PATCH /api/v1/tasks/:taskId`).
 *
 * Explicit `null` clears nullable fields (`description`, `runId`,
 * `parentTaskId`, `assignedAgentId`, `result`, `errorMessage`). Setting
 * `status` to `'blocked'` is rejected with `422 DERIVED_STATUS_NOT_WRITABLE`
 * because `blocked` is derived from unmet dependencies.
 */
export class UpdateTaskDto {
  @ApiPropertyOptional({
    description: 'Updated task title (cannot be empty or null)',
    maxLength: MAX_TASK_TITLE_LENGTH,
  })
  @IsOptional()
  @Transform(trimIfString)
  @IsString({ message: 'title must be a string' })
  @IsNotEmpty({ message: 'title must not be empty' })
  @MaxLength(MAX_TASK_TITLE_LENGTH, {
    message: `title must not exceed ${MAX_TASK_TITLE_LENGTH} characters`,
  })
  title?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated description (explicit null clears it)',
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
    description:
      'Updated lifecycle status ("blocked" is derived from unmet dependencies and cannot be written directly)',
    enum: TASK_STATUSES,
  })
  @IsOptional()
  @IsIn(TASK_STATUSES, {
    message: `status must be one of: ${TASK_STATUSES.join(', ')}`,
  })
  status?: TaskStatus;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated run ID association (explicit null detaches from run)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'runId must be a UUIDv7' })
  runId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Updated parent task ID (explicit null promotes to root task; cycles and depth/breadth caps are enforced)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'parentTaskId must be a UUIDv7' })
  parentTaskId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Updated assigned agent ID (explicit null unassigns)',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID('7', { message: 'assignedAgentId must be a UUIDv7' })
  assignedAgentId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Compact JSON result payload (capped at 64 KiB; explicit null clears it)',
  })
  @IsOptional()
  result?: unknown;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Failure description (explicit null clears it)',
    maxLength: MAX_TASK_ERROR_MESSAGE_LENGTH,
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsString({ message: 'errorMessage must be a string' })
  @MaxLength(MAX_TASK_ERROR_MESSAGE_LENGTH, {
    message: `errorMessage must not exceed ${MAX_TASK_ERROR_MESSAGE_LENGTH} characters`,
  })
  errorMessage?: string | null;
}
