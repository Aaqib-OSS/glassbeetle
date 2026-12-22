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
import { ApiErrorResponseDto } from '../../common/http/api-error.js';
import { ParseUuidV7Pipe } from '../../common/identifiers/index.js';
import { ProvidersService } from './providers.service.js';
import {
  CreateProviderDto,
  ListProvidersQueryDto,
  PaginatedProvidersResponseDto,
  ProviderResponseDto,
  UpdateProviderDto,
} from './dto/provider.dto.js';

/**
 * REST resource for AI provider configurations.
 *
 * A provider represents a configured connection to an AI service — hosted
 * (Anthropic, OpenAI, Google) or local (Ollama, LM Studio) — and is the root
 * of the provider → model → credential hierarchy. Nothing in Glassbeetle can
 * call a model until a provider exists.
 *
 * ### Cascade on delete
 * Deleting a provider destroys:
 * - every **model** that belongs to it (`ON DELETE CASCADE`);
 * - the **credential** row, including the encrypted API key and its nonce —
 *   the key is unrecoverable once deleted;
 * - any **agent** whose `modelId` pointed at one of the deleted models has
 *   `modelId` set to `null` (`ON DELETE SET NULL`) and will be unable to run
 *   until reassigned.
 *
 * ### Credentials
 * Credential values are never readable or writable through these endpoints.
 * Use `GET|PUT|DELETE /api/v1/providers/:providerId/credential` instead.
 *
 * ### No outbound calls
 * Creating or updating a provider only stores configuration. No connectivity
 * check or API call is made to the provider at any point.
 */
@ApiTags('providers')
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providersService: ProvidersService) {}

  /**
   * List providers.
   *
   * Returns an empty collection when there are none. Supports filtering by
   * `kind`, `enabled`, and `isLocal`, plus `sort`, `order`, `limit`, and
   * `offset` for pagination.
   */
  @Get()
  @ApiOperation({
    summary: 'List providers',
    description:
      'Returns a paginated collection of configured AI providers. Supports filtering by `kind`, `enabled`, and `isLocal`. Credential values are never included here.',
  })
  @ApiOkResponse({
    description: 'Paginated list of providers',
    type: PaginatedProvidersResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid pagination, sorting, or filter query parameters',
    type: ApiErrorResponseDto,
  })
  findAll(@Query() query: ListProvidersQueryDto) {
    return this.providersService.findAll(query);
  }

  /**
   * Create a provider.
   *
   * `baseUrl` is required when `kind` is `ollama`, `lmstudio`, or
   * `openai_compatible`. For `anthropic`, `openai`, and `google` it is an
   * optional endpoint override. Returns 400 for invalid input.
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a provider',
    description:
      'Creates a new AI provider configuration without making any outbound network call. `baseUrl` is required when `kind` is `ollama`, `lmstudio`, or `openai_compatible`, and optional for hosted kinds. `isLocal` is always forced to `true` for `ollama` and `lmstudio`.',
  })
  @ApiCreatedResponse({
    description: 'Provider created successfully',
    type: ProviderResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Validation failure (e.g. invalid kind, invalid URL, or missing baseUrl for a local/custom kind)',
    type: ApiErrorResponseDto,
  })
  create(@Body() dto: CreateProviderDto) {
    return this.providersService.create(dto);
  }

  /**
   * Retrieve a single provider by ID.
   *
   * Returns 404 when no provider with that ID exists.
   */
  @Get(':providerId')
  @ApiOperation({
    summary: 'Retrieve a provider',
    description:
      'Returns a single provider configuration by ID. Credential metadata is served separately at `GET /providers/:providerId/credential`.',
  })
  @ApiParam({
    name: 'providerId',
    description: 'Unique provider identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'Provider found and returned',
    type: ProviderResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed providerId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No provider found with that ID',
    type: ApiErrorResponseDto,
  })
  findOne(@Param('providerId', ParseUuidV7Pipe) providerId: string) {
    return this.providersService.findOne(providerId);
  }

  /**
   * Partially update a provider.
   *
   * Only the fields present in the request body are changed; all others are
   * left untouched. Returns 400 for invalid input, 404 when not found.
   */
  @Patch(':providerId')
  @ApiOperation({
    summary: 'Update a provider',
    description:
      'Partially updates a provider configuration without making any outbound call. Explicit `baseUrl: null` resets hosted providers to their default endpoint. An unchanged payload is a no-op that preserves `updatedAt`.',
  })
  @ApiParam({
    name: 'providerId',
    description: 'Unique provider identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiOkResponse({
    description: 'Provider updated successfully',
    type: ProviderResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Malformed providerId or invalid update (e.g. switching to ollama without a baseUrl)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No provider found with that ID',
    type: ApiErrorResponseDto,
  })
  update(
    @Param('providerId', ParseUuidV7Pipe) providerId: string,
    @Body() dto: UpdateProviderDto,
  ) {
    return this.providersService.update(providerId, dto);
  }

  /**
   * Delete a provider.
   *
   * The delete cascades to models and credentials; agents that referenced
   * deleted models have their `modelId` set to `null`. Returns 204 on
   * success, 404 when not found.
   */
  @Delete(':providerId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a provider',
    description: `Permanently deletes a provider configuration.

Cascade behaviour:
- \`models\` (provider_id NOT NULL): CASCADE — every model belonging to this provider is permanently deleted.
- \`provider_credentials\` (provider_id NOT NULL): CASCADE — the encrypted API key and nonce are permanently destroyed and cannot be recovered.
- \`agents\` (model_id nullable): SET NULL — agents referencing deleted models survive with \`modelId\` cleared to \`null\`.`,
  })
  @ApiParam({
    name: 'providerId',
    description: 'Unique provider identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  @ApiNoContentResponse({
    description: 'Provider deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Malformed providerId (must be UUIDv7)',
    type: ApiErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No provider found with that ID',
    type: ApiErrorResponseDto,
  })
  remove(@Param('providerId', ParseUuidV7Pipe) providerId: string): void {
    this.providersService.remove(providerId);
  }
}
