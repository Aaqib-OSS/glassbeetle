import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiErrorResponseDto } from '../../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../../common/identifiers/index.js';
import type { PaginatedResponse } from '../../../common/pagination/paginated-response.dto.js';
import {
  BulkDeleteQueryDto,
  BulkDeleteResponseDto,
  CreateSharedMemoryDto,
  ListSharedMemoriesQueryDto,
  PaginatedSharedMemoriesResponseDto,
  SharedMemoryResponseDto,
  UpdateSharedMemoryDto,
} from './dto/index.js';
import { SharedMemoriesService } from './shared-memories.service.js';

/**
 * Controller exposing endpoints for shared (global) memory.
 *
 * Endpoints:
 * - `GET /api/v1/memories`: Lists global shared memories with pagination, sorting, and filters.
 * - `POST /api/v1/memories`: Appends a new global shared memory.
 * - `DELETE /api/v1/memories`: Clears all shared memories (requires ?confirm=true).
 * - `GET /api/v1/memories/:memoryId`: Retrieves a single shared memory.
 * - `PATCH /api/v1/memories/:memoryId`: Partially updates an existing shared memory.
 * - `DELETE /api/v1/memories/:memoryId`: Deletes a shared memory.
 */
@ApiTags('memories')
@Controller('memories')
export class SharedMemoriesController {
  constructor(private readonly sharedMemoriesService: SharedMemoriesService) {}

  /**
   * `GET /memories` — the shared memories every agent can see.
   *
   * Filterable by tag and by content; see `docs/memory-tags.md` for the `all`
   * and `any` tag modes.
   */
  @Get()
  @ApiOperation({
    summary: 'List shared memories',
    description:
      'Returns a paginated list of global shared memories visible to all agents. Supports filtering by tag(s) in "all" or "any" mode and substring search over content.',
  })
  @ApiOkResponse({
    description: 'Paginated list of shared memories',
    type: PaginatedSharedMemoriesResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid pagination, sorting, or filter query parameters',
    type: ApiErrorResponseDto,
  })
  async findAll(
    @Query() query: ListSharedMemoriesQueryDto,
  ): Promise<PaginatedResponse<SharedMemoryResponseDto>> {
    return this.sharedMemoriesService.findAll(query);
  }

  /**
   * `POST /memories` — remember something for every agent.
   *
   * Sets the `Location` header, which is why it takes the response object.
   * Tags are lowercased, de-duplicated and sorted on write.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a shared memory',
    description:
      'Appends a new global shared memory available to every agent. Tags are lowercased, deduplicated, and sorted on write. Sets the `Location` header to the newly created memory URI.',
  })
  @ApiCreatedResponse({
    description: 'Shared memory created successfully',
    type: SharedMemoryResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created shared memory',
        schema: {
          type: 'string',
          example: '/api/v1/memories/018f3a9e-0000-7000-8000-000000000001',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Request body validation failure (e.g. empty content, too many tags, or server-managed fields supplied)',
    type: ApiErrorResponseDto,
  })
  async create(
    @Body() dto: CreateSharedMemoryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SharedMemoryResponseDto> {
    const created = await this.sharedMemoriesService.create(dto);
    res.setHeader('Location', `/api/v1/memories/${created.id}`);
    return created;
  }

  /**
   * `DELETE /memories?confirm=true` — forget everything shared.
   *
   * The query DTO is bound but unused: its only job is to make the global
   * `ValidationPipe` reject a request without `confirm=true`. Answers 200 with
   * the count rather than 204, since how much was destroyed is the only record
   * left.
   */
  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Clear all shared memories',
    description:
      'Permanently and irreversibly deletes all global shared memories. This operation cannot be undone. Requires explicit confirmation via the `?confirm=true` query parameter.',
  })
  @ApiQuery({
    name: 'confirm',
    description:
      'Safety confirmation parameter. Must be set to "true" to authorize irreversible deletion.',
    required: true,
    type: String,
    example: 'true',
  })
  @ApiOkResponse({
    description: 'Shared memories successfully cleared',
    type: BulkDeleteResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Missing or invalid confirmation parameter',
    type: ApiErrorResponseDto,
  })
  async removeAll(
    @Query() _query: BulkDeleteQueryDto,
  ): Promise<BulkDeleteResponseDto> {
    return this.sharedMemoriesService.removeAll();
  }

  /**
   * `GET /memories/:memoryId` — one shared memory.
   */
  @Get(':memoryId')
  @ApiOperation({
    summary: 'Retrieve a shared memory',
    description: 'Returns a single global shared memory by ID.',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'Shared memory found and returned',
    type: SharedMemoryResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed memoryId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No shared memory found with that ID',
    type: ApiErrorResponseDto,
  })
  async findOne(
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
  ): Promise<SharedMemoryResponseDto> {
    return this.sharedMemoriesService.findOne(memoryId);
  }

  /**
   * `PATCH /memories/:memoryId` — revise a shared memory.
   */
  @Patch(':memoryId')
  @ApiOperation({
    summary: 'Update a shared memory',
    description:
      'Partially updates the content and/or tags of a global shared memory. An empty body is a no-op that preserves `updatedAt`.',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'Shared memory updated successfully',
    type: SharedMemoryResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed memoryId or request body validation failure',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No shared memory found with that ID',
    type: ApiErrorResponseDto,
  })
  async update(
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
    @Body() dto: UpdateSharedMemoryDto,
  ): Promise<SharedMemoryResponseDto> {
    return this.sharedMemoriesService.update(memoryId, dto);
  }

  /**
   * `DELETE /memories/:memoryId` — forget one shared memory.
   */
  @Delete(':memoryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a shared memory',
    description:
      'Permanently deletes a single global shared memory. This operation cannot be undone.',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiNoContentResponse({
    description: 'Shared memory deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed memoryId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No shared memory found with that ID',
    type: ApiErrorResponseDto,
  })
  async remove(
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
  ): Promise<void> {
    await this.sharedMemoriesService.remove(memoryId);
  }
}
