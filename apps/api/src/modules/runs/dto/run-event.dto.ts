import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { parseJsonColumn } from '../../../common/persistence/row-mapping.js';
import {
  RUN_EVENT_TYPES,
  type RunEventRecord,
  type RunEventRow,
  type RunEventType,
} from '../run-events.types.js';

/**
 * Serialised representation of a persisted run event emitted in SSE `data` frames.
 */
export class RunEventDto implements RunEventRecord {
  @ApiProperty({
    description: 'Unique event identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000020',
  })
  readonly id!: string;

  @ApiProperty({
    description: 'Identifier of the owning run (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  readonly runId!: string;

  @ApiProperty({
    type: 'integer',
    description:
      'Strictly monotonic sequence number unique within the run, starting at 1',
    example: 1,
  })
  readonly sequence!: number;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the event was recorded',
    example: '2026-12-23T10:00:00.123Z',
  })
  readonly occurredAt!: string;

  @ApiProperty({
    description: 'Event type from the closed run-events vocabulary',
    enum: RUN_EVENT_TYPES,
    example: 'run.started',
  })
  readonly type!: RunEventType;

  @ApiProperty({
    description: 'Structured JSON payload describing the event',
    type: 'object',
    additionalProperties: true,
    example: {
      targetType: 'agent',
      targetId: '018f3a9e-0000-7000-8000-000000000001',
    },
  })
  readonly payload!: Record<string, unknown>;
}

/**
 * Query parameters for `GET /api/v1/runs/:runId/events`.
 */
export class StreamRunEventsQueryDto {
  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    description:
      'Replay only events with sequence strictly greater than this cursor. Combined with the Last-Event-ID header via max().',
    example: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'after must be an integer' })
  @Min(0, { message: 'after must be greater than or equal to 0' })
  readonly after?: number;
}

/**
 * Query parameters for `GET /api/v1/events`.
 */
export class StreamEventsQueryDto {
  @ApiPropertyOptional({
    description: 'Filter live events by event type',
    enum: RUN_EVENT_TYPES,
    example: 'agent.started',
  })
  @IsOptional()
  @IsIn(RUN_EVENT_TYPES, {
    message: `type must be one of: ${RUN_EVENT_TYPES.join(', ')}`,
  })
  readonly type?: RunEventType;

  @ApiPropertyOptional({
    description: 'Filter live events to a single run identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000010',
  })
  @IsOptional()
  @IsUUID('7', { message: 'runId must be a valid UUIDv7' })
  readonly runId?: string;
}

/**
 * Maps a raw SQLite `run_events` row to {@link RunEventDto}.
 */
export function mapRunEventRowToDto(row: RunEventRow): RunEventDto {
  const parsed = parseJsonColumn<Record<string, unknown>>(row.payload, {});
  const payload =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};

  return {
    id: row.id,
    runId: row.run_id,
    sequence: row.sequence,
    occurredAt: row.occurred_at,
    type: row.type,
    payload,
  };
}
