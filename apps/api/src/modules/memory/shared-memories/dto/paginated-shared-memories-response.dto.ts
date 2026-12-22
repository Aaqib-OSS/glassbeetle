import { ApiProperty } from '@nestjs/swagger';
import type { PaginatedResponse } from '../../../../common/pagination/paginated-response.dto.js';
import { SharedMemoryResponseDto } from './shared-memory-response.dto.js';

/**
 * Paginated collection envelope for global shared memory resources.
 */
export class PaginatedSharedMemoriesResponseDto implements PaginatedResponse<SharedMemoryResponseDto> {
  @ApiProperty({
    type: [SharedMemoryResponseDto],
    description: 'Items in the current page',
  })
  readonly items!: readonly SharedMemoryResponseDto[];

  @ApiProperty({
    example: 18,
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
