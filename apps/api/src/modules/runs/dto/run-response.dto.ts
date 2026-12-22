import { ApiProperty } from '@nestjs/swagger';
import { PaginatedResponseDto } from '../../../common/pagination/paginated-response.dto.js';
import { RUN_STATUSES, type RunStatus } from '../runs.types.js';
import { RunInputDto, RunTargetDto } from './create-run.dto.js';

/**
 * Serialised representation of a persisted run resource.
 */
export class RunResponseDto {
  @ApiProperty({
    description: 'Unique run identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'Target entity executed by this run',
    type: RunTargetDto,
  })
  readonly target!: RunTargetDto;

  @ApiProperty({
    description: 'Associated project identifier, or null when unfiled',
    type: String,
    nullable: true,
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  readonly projectId!: string | null;

  @ApiProperty({
    description:
      'Associated chat identifier, or null before a backing chat is created',
    type: String,
    nullable: true,
    example: '018f3a9e-0000-7000-8000-000000000003',
  })
  readonly chatId!: string | null;

  @ApiProperty({
    description: 'Current lifecycle state of the run',
    enum: RUN_STATUSES,
    example: 'queued',
  })
  readonly status!: RunStatus;

  @ApiProperty({
    description: 'Input payload supplied when creating the run',
    type: RunInputDto,
  })
  readonly input!: RunInputDto;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when execution began, or null if not yet started',
    type: String,
    nullable: true,
    example: '2026-12-22T14:00:00.500Z',
  })
  readonly startedAt!: string | null;

  @ApiProperty({
    description:
      'ISO-8601 UTC timestamp when execution reached a terminal state, or null while active',
    type: String,
    nullable: true,
    example: '2026-12-22T14:00:04.250Z',
  })
  readonly endedAt!: string | null;

  @ApiProperty({
    description:
      'Machine-readable failure code when status is failed, otherwise null',
    type: String,
    nullable: true,
    example: null,
  })
  readonly errorCode!: string | null;

  @ApiProperty({
    description:
      'Human-readable failure summary when status is failed, otherwise null',
    type: String,
    nullable: true,
    example: null,
  })
  readonly errorMessage!: string | null;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the run was created',
    example: '2026-12-22T14:00:00.000Z',
  })
  readonly createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the run was last updated',
    example: '2026-12-22T14:00:00.000Z',
  })
  readonly updatedAt!: string;
}

/**
 * Concrete paginated response DTO for `GET /api/v1/runs`.
 */
export class PaginatedRunsResponseDto extends PaginatedResponseDto<RunResponseDto> {
  @ApiProperty({
    type: [RunResponseDto],
    description: 'Page of run items',
  })
  declare readonly items: RunResponseDto[];
}
