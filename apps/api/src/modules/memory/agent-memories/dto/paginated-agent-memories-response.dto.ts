import { ApiProperty } from '@nestjs/swagger';
import type { PaginatedResponse } from '../../../../common/pagination/paginated-response.dto.js';
import { AgentMemoryResponseDto } from './agent-memory-response.dto.js';

/**
 * Paginated collection envelope for agent-private memory resources.
 */
export class PaginatedAgentMemoriesResponseDto implements PaginatedResponse<AgentMemoryResponseDto> {
  @ApiProperty({
    type: [AgentMemoryResponseDto],
    description: 'Items in the current page',
  })
  readonly items!: readonly AgentMemoryResponseDto[];

  @ApiProperty({
    example: 12,
    description: 'Total number of items matching filters',
  })
  readonly total!: number;

  @ApiProperty({
    example: 50,
    description: 'Maximum number of items returned per page',
  })
  readonly limit!: number;

  @ApiProperty({
    example: 0,
    description: 'Offset of the first item returned',
  })
  readonly offset!: number;
}
