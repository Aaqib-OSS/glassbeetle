import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { IsUuidV7OrNullLiteral } from '../../../common/identifiers/index.js';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import {
  RUN_STATUSES,
  RUN_TARGET_TYPES,
  type RunStatus,
  type RunTargetType,
} from '../runs.types.js';

/**
 * Query parameters for `GET /api/v1/runs`.
 */
export class ListRunsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter runs by lifecycle status',
    enum: RUN_STATUSES,
    example: 'running',
  })
  @IsOptional()
  @IsIn(RUN_STATUSES, {
    message: `status must be one of: ${RUN_STATUSES.join(', ')}`,
  })
  readonly status?: RunStatus;

  @ApiPropertyOptional({
    description:
      'Filter runs by target type (`target.type`: `agent` or `team`)',
    enum: RUN_TARGET_TYPES,
    example: 'agent',
  })
  @IsOptional()
  @IsIn(RUN_TARGET_TYPES, {
    message: `targetType must be one of: ${RUN_TARGET_TYPES.join(', ')}`,
  })
  readonly targetType?: RunTargetType;

  @ApiPropertyOptional({
    description: 'Filter runs by target entity identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @IsOptional()
  @IsUUID('7', { message: 'targetId must be a valid UUIDv7' })
  readonly targetId?: string;

  @ApiPropertyOptional({
    description:
      'Filter runs by project ID (UUIDv7). Pass "null" to match runs not assigned to any project.',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  readonly projectId?: string;

  @ApiPropertyOptional({
    description:
      'Filter runs by chat ID (UUIDv7). Pass "null" to match runs without an associated chat.',
    example: '018f3a9e-0000-7000-8000-000000000003',
  })
  @IsOptional()
  @IsUuidV7OrNullLiteral()
  readonly chatId?: string;
}
