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
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../common/identifiers/index.js';
import type { PaginatedResponse } from '../../common/pagination/paginated-response.dto.js';
import {
  CreateSystemPromptDto,
  ListSystemPromptsQueryDto,
  PaginatedSystemPromptsResponseDto,
  SystemPromptResponseDto,
  UpdateSystemPromptDto,
} from './dto/index.js';
import { SystemPromptsService } from './system-prompts.service.js';

/**
 * Controller exposing REST CRUD endpoints for system prompt templates.
 *
 * Routes:
 * - `GET /api/v1/system-prompts`: List system prompts with pagination, sorting and filter.
 * - `POST /api/v1/system-prompts`: Create a new system prompt template.
 * - `GET /api/v1/system-prompts/:promptId`: Retrieve a single system prompt template.
 * - `PATCH /api/v1/system-prompts/:promptId`: Partially update an existing system prompt template.
 * - `DELETE /api/v1/system-prompts/:promptId`: Permanently delete a system prompt template.
 */
@ApiTags('system-prompts')
@Controller('system-prompts')
export class SystemPromptsController {
  constructor(private readonly systemPromptsService: SystemPromptsService) {}

  /**
   * `GET /system-prompts` — paginated list, filterable by name.
   */
  @Get()
  @ApiOperation({
    summary: 'List system prompts',
    description:
      'Returns a paginated list of reusable system prompt templates. Supports filtering by name substring (`name` or `search`) and sorting.',
  })
  @ApiOkResponse({
    description: 'Paginated list of system prompts',
    type: PaginatedSystemPromptsResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid pagination, sorting, or filter query parameters',
    type: ApiErrorResponseDto,
  })
  async findAll(
    @Query() query: ListSystemPromptsQueryDto,
  ): Promise<PaginatedResponse<SystemPromptResponseDto>> {
    return this.systemPromptsService.findAll(query);
  }

  /**
   * `GET /system-prompts/:promptId` — one prompt with its content.
   */
  @Get(':promptId')
  @ApiOperation({
    summary: 'Retrieve a system prompt',
    description: 'Returns a single reusable system prompt template by ID.',
  })
  @ApiParam({
    name: 'promptId',
    description: 'Unique system prompt identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'System prompt found and returned',
    type: SystemPromptResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed promptId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No system prompt found with that ID',
    type: ApiErrorResponseDto,
  })
  async findOne(
    @Param('promptId', ParseUuidV7Pipe) promptId: string,
  ): Promise<SystemPromptResponseDto> {
    return this.systemPromptsService.findOne(promptId);
  }

  /**
   * `POST /system-prompts` — create a prompt template.
   *
   * Sets the `Location` header, which is why it takes the response object.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a system prompt',
    description:
      'Creates a new reusable system prompt template that agents can link by ID. Sets the `Location` header to the newly created prompt URI.',
  })
  @ApiCreatedResponse({
    description: 'System prompt created successfully',
    type: SystemPromptResponseDto,
    headers: {
      Location: {
        description: 'URI of the newly created system prompt',
        schema: {
          type: 'string',
          example:
            '/api/v1/system-prompts/018f3a9e-0000-7000-8000-000000000001',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Request validation failure (e.g. missing name or content, over-long fields, or server-managed fields supplied)',
    type: ApiErrorResponseDto,
  })
  async create(
    @Body() dto: CreateSystemPromptDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SystemPromptResponseDto> {
    const created = await this.systemPromptsService.create(dto);
    res.setHeader('Location', `/api/v1/system-prompts/${created.id}`);
    return created;
  }

  /**
   * `PATCH /system-prompts/:promptId` — change the name or the content.
   *
   * Agents referencing the prompt see the new content immediately; a template
   * is shared by reference, not copied into the agents that use it.
   */
  @Patch(':promptId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update a system prompt',
    description:
      'Partially updates the name and/or content of a system prompt template. Agents referencing this template see the updated content immediately. An empty body is a no-op that preserves `updatedAt`.',
  })
  @ApiParam({
    name: 'promptId',
    description: 'Unique system prompt identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'System prompt updated successfully',
    type: SystemPromptResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed promptId or request body validation failure',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No system prompt found with that ID',
    type: ApiErrorResponseDto,
  })
  async update(
    @Param('promptId', ParseUuidV7Pipe) promptId: string,
    @Body() dto: UpdateSystemPromptDto,
  ): Promise<SystemPromptResponseDto> {
    return this.systemPromptsService.update(promptId, dto);
  }

  /**
   * `DELETE /system-prompts/:promptId` — delete a prompt template.
   *
   * Referencing agents survive with `systemPromptId` cleared to `null`, since
   * the schema declares `ON DELETE SET NULL`. Deleting a prompt therefore
   * changes how those agents are configured without telling the client which
   * ones were affected.
   */
  @Delete(':promptId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a system prompt',
    description: `Permanently deletes a system prompt template.

Cascade behaviour:
- \`agents\` (system_prompt_id nullable): SET NULL — agents referencing this template survive intact with \`systemPromptId\` cleared to \`null\`.`,
  })
  @ApiParam({
    name: 'promptId',
    description: 'Unique system prompt identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiNoContentResponse({
    description: 'System prompt deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed promptId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No system prompt found with that ID',
    type: ApiErrorResponseDto,
  })
  async delete(
    @Param('promptId', ParseUuidV7Pipe) promptId: string,
  ): Promise<void> {
    await this.systemPromptsService.delete(promptId);
  }
}
