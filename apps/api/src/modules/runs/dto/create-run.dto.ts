import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  RUN_OPERATIONS,
  RUN_TARGET_TYPES,
  type RunOperation,
  type RunTargetType,
} from '../runs.types.js';

/** Maximum character length of a run instruction payload. */
export const MAX_RUN_INSTRUCTION_LENGTH = 100_000;

/**
 * Target descriptor identifying which agent or team a run executes.
 */
export class RunTargetDto {
  @ApiProperty({
    description: 'Type of execution target',
    enum: RUN_TARGET_TYPES,
    example: 'agent',
  })
  @IsIn(RUN_TARGET_TYPES, {
    message: `target.type must be one of: ${RUN_TARGET_TYPES.join(', ')}`,
  })
  readonly type!: RunTargetType;

  @ApiProperty({
    description: 'Unique identifier of the target agent or team (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @IsUUID('7', { message: 'target.id must be a valid UUIDv7' })
  readonly id!: string;
}

/**
 * Input payload passed to a run.
 */
export class RunInputDto {
  @ApiProperty({
    description: 'Instruction or prompt describing the work to execute',
    example: 'Analyse and improve this repository.',
    maxLength: MAX_RUN_INSTRUCTION_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'input.instruction must not be empty' })
  @MaxLength(MAX_RUN_INSTRUCTION_LENGTH, {
    message: `input.instruction must not exceed ${MAX_RUN_INSTRUCTION_LENGTH} characters`,
  })
  readonly instruction!: string;

  @ApiPropertyOptional({
    description:
      'Optional execution operation discriminator (e.g. "compaction" for POST /chats/:chatId/compact runs)',
    enum: RUN_OPERATIONS,
    example: 'completion',
  })
  @IsOptional()
  @IsIn(RUN_OPERATIONS, {
    message: `input.operation must be one of: ${RUN_OPERATIONS.join(', ')}`,
  })
  readonly operation?: RunOperation;
}

/**
 * Request body for `POST /api/v1/runs`.
 */
export class CreateRunDto {
  @ApiProperty({
    description: 'Target entity to execute',
    type: RunTargetDto,
  })
  @IsDefined({ message: 'target is required' })
  @ValidateNested()
  @Type(() => RunTargetDto)
  readonly target!: RunTargetDto;

  @ApiPropertyOptional({
    description:
      'Optional project identifier to associate with this run (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000002',
    nullable: true,
  })
  @IsOptional()
  @IsUUID('7', { message: 'projectId must be a valid UUIDv7' })
  readonly projectId?: string | null;

  @ApiPropertyOptional({
    description:
      'Optional existing chat identifier owned by the target (UUIDv7). When omitted, a dedicated backing chat is created when the run executes.',
    example: '018f3a9e-0000-7000-8000-000000000003',
    nullable: true,
  })
  @IsOptional()
  @IsUUID('7', { message: 'chatId must be a valid UUIDv7' })
  readonly chatId?: string | null;

  @ApiProperty({
    description: 'Input payload for the execution',
    type: RunInputDto,
  })
  @IsDefined({ message: 'input is required' })
  @ValidateNested()
  @Type(() => RunInputDto)
  readonly input!: RunInputDto;
}
