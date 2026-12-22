import { ApiProperty } from '@nestjs/swagger';
import type { PaginatedResponse } from '../../../common/pagination/paginated-response.dto.js';
import { SystemPromptResponseDto } from './system-prompt-response.dto.js';

/**
 * Paginated collection envelope for system prompt resources.
 */
export class PaginatedSystemPromptsResponseDto implements PaginatedResponse<SystemPromptResponseDto> {
  @ApiProperty({
    type: [SystemPromptResponseDto],
    description: 'Items in the current page',
  })
  readonly items!: readonly SystemPromptResponseDto[];

  @ApiProperty({
    example: 6,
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
