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
import { AgentMemoriesService } from './agent-memories.service.js';
import {
  AgentMemoryResponseDto,
  BulkDeleteQueryDto,
  BulkDeleteResponseDto,
  CreateAgentMemoryDto,
  ListAgentMemoriesQueryDto,
  PaginatedAgentMemoriesResponseDto,
  UpdateAgentMemoryDto,
} from './dto/index.js';

/**
 * Controller exposing collection endpoints for an agent's private memory.
 *
 * Endpoints:
 * - `GET /api/v1/agents/:agentId/memories`: Lists private memories of the specified agent.
 * - `POST /api/v1/agents/:agentId/memories`: Appends a new private memory to the agent.
 * - `DELETE /api/v1/agents/:agentId/memories`: Clears an agent's private memories (requires ?confirm=true).
 * - `GET /api/v1/agents/:agentId/memories/:memoryId`: Retrieves a single private memory.
 * - `PATCH /api/v1/agents/:agentId/memories/:memoryId`: Updates a private memory.
 * - `DELETE /api/v1/agents/:agentId/memories/:memoryId`: Deletes a single private memory.
 */
@ApiTags('agent-memories')
@Controller('agents/:agentId/memories')
export class AgentMemoriesController {
  constructor(private readonly agentMemoriesService: AgentMemoriesService) {}

  /**
   * `GET /agents/:agentId/memories` — one agent's private memories.
   *
   * Filterable by tag and by content; see `docs/memory-tags.md` for the `all`
   * and `any` tag modes.
   *
   * @throws NotFoundException (404) when the agent does not exist, rather than
   * returning an empty list for an agent that is not there.
   */
  @Get()
  @ApiOperation({
    summary: "List an agent's private memories",
    description:
      'Returns a paginated list of private memories belonging to the specified agent. Supports filtering by tag(s) in "all" or "any" mode and substring search over content. Returns 404 when the agent does not exist.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: "Paginated list of the agent's private memories",
    type: PaginatedAgentMemoriesResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid agentId or query parameters',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No agent found with that ID',
    type: ApiErrorResponseDto,
  })
  async findAll(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Query() query: ListAgentMemoriesQueryDto,
  ): Promise<PaginatedResponse<AgentMemoryResponseDto>> {
    return this.agentMemoriesService.findAll(agentId, query);
  }

  /**
   * `POST /agents/:agentId/memories` — remember something for this agent.
   *
   * Sets the `Location` header, which is why it takes the response object.
   * Tags are lowercased, de-duplicated and sorted on write.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a private memory for an agent',
    description:
      'Appends a new private memory scoped to the specified agent. Tags are lowercased, deduplicated, and sorted on write. Sets the `Location` header to the newly created memory URI.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiCreatedResponse({
    description: 'Agent memory created successfully',
    type: AgentMemoryResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created agent memory',
        schema: {
          type: 'string',
          example:
            '/api/v1/agents/018f3a9e-0000-7000-8000-000000000001/memories/018f3a9e-0000-7000-8000-000000000002',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Invalid agentId or request body validation failure (e.g. empty content, too many tags, or server-managed fields supplied)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No agent found with that ID',
    type: ApiErrorResponseDto,
  })
  async create(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Body() dto: CreateAgentMemoryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AgentMemoryResponseDto> {
    const created = await this.agentMemoriesService.create(agentId, dto);
    res.setHeader(
      'Location',
      `/api/v1/agents/${agentId}/memories/${created.id}`,
    );
    return created;
  }

  /**
   * `DELETE /agents/:agentId/memories?confirm=true` — forget everything.
   *
   * The query DTO is bound but unused: its only job is to make the global
   * `ValidationPipe` reject a request without `confirm=true`, so the guard is
   * declarative and appears in the OpenAPI document. Answers 200 with the
   * count rather than 204, since how much was destroyed is the only record
   * left.
   */
  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Clear an agent's private memories",
    description:
      'Permanently and irreversibly deletes all private memories belonging to the specified agent. This operation cannot be undone. Requires explicit confirmation via the `?confirm=true` query parameter.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier',
    example: '018f3a9e-0000-7000-8000-000000000001',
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
    description: "Agent's private memories successfully cleared",
    type: BulkDeleteResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Missing or invalid confirmation parameter',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No agent found with that ID',
    type: ApiErrorResponseDto,
  })
  async removeAll(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Query() _query: BulkDeleteQueryDto,
  ): Promise<BulkDeleteResponseDto> {
    return this.agentMemoriesService.removeAll(agentId);
  }

  /**
   * `GET /agents/:agentId/memories/:memoryId` — one memory.
   *
   * Both ids are used in the query; see {@link AgentMemoriesService} on why
   * the parent scope is not optional.
   */
  @Get(':memoryId')
  @ApiOperation({
    summary: 'Retrieve a single agent memory',
    description:
      'Returns one private memory belonging to the specified agent. Scoped to both `agentId` and `memoryId`; returns 404 when the agent does not exist or the memory does not belong to that agent.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  @ApiOkResponse({
    description: 'Agent memory found and returned',
    type: AgentMemoryResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed agentId or memoryId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No such agent or memory belonging to that agent',
    type: ApiErrorResponseDto,
  })
  async findOne(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
  ): Promise<AgentMemoryResponseDto> {
    return this.agentMemoriesService.findOne(agentId, memoryId);
  }

  /**
   * `PATCH /agents/:agentId/memories/:memoryId` — revise a memory.
   */
  @Patch(':memoryId')
  @ApiOperation({
    summary: "Update an agent's private memory",
    description:
      'Partially updates the content and/or tags of a private memory belonging to the specified agent. An empty body is a no-op that preserves `updatedAt`.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  @ApiOkResponse({
    description: 'Agent memory updated successfully',
    type: AgentMemoryResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed identifier or request body validation failure',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No such agent or memory belonging to that agent',
    type: ApiErrorResponseDto,
  })
  async update(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
    @Body() dto: UpdateAgentMemoryDto,
  ): Promise<AgentMemoryResponseDto> {
    return this.agentMemoriesService.update(agentId, memoryId, dto);
  }

  /**
   * `DELETE /agents/:agentId/memories/:memoryId` — forget one memory.
   */
  @Delete(':memoryId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a single agent memory',
    description:
      'Permanently deletes one private memory belonging to the specified agent. This operation cannot be undone.',
  })
  @ApiParam({
    name: 'agentId',
    description: 'Unique agent identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiParam({
    name: 'memoryId',
    description: 'Unique memory identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000002',
  })
  @ApiNoContentResponse({
    description: 'Agent memory deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed agentId or memoryId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No such agent or memory belonging to that agent',
    type: ApiErrorResponseDto,
  })
  async remove(
    @Param('agentId', ParseUuidV7Pipe) agentId: string,
    @Param('memoryId', ParseUuidV7Pipe) memoryId: string,
  ): Promise<void> {
    await this.agentMemoriesService.remove(agentId, memoryId);
  }
}
