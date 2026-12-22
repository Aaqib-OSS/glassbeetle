import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { TransformBoolean } from '../../../common/pagination/boolean-query.decorator.js';
import type { PaginatedResponse } from '../../../common/pagination/paginated-response.dto.js';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';

/**
 * The six provider kinds supported by Glassbeetle.
 *
 * `ollama` and `lmstudio` are always local runtimes; `anthropic`, `openai` and
 * `google` are always remote; `openai_compatible` may be either.
 */
export const PROVIDER_KINDS = [
  'anthropic',
  'openai',
  'google',
  'ollama',
  'lmstudio',
  'openai_compatible',
] as const;

/**
 * One of the six supported provider kinds, matching the `CHECK` constraint on
 * `providers.kind`.
 */
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/**
 * Kinds that require a `base_url` because they have no fixed endpoint.
 *
 * `anthropic`, `openai` and `google` have well-known URLs and therefore treat
 * `base_url` as an optional override. `ollama`, `lmstudio` and
 * `openai_compatible` have no canonical address — the user must supply one.
 */
export const LOCAL_OR_CUSTOM_KINDS: ReadonlySet<ProviderKind> = new Set([
  'ollama',
  'lmstudio',
  'openai_compatible',
]);

/**
 * Kinds that are always local runtimes.
 *
 * `is_local` is **derived** for `ollama` and `lmstudio`; the client value is
 * ignored for these kinds and the field is forced to `true`. For every other
 * kind, the client may set `isLocal` explicitly (default `false`).
 *
 * Rationale: Ollama and LM Studio are desktop applications that only ever bind
 * to the local machine. Storing a client-supplied `false` for them would be
 * misleading and could affect routing decisions in adapter code.
 */
export const ALWAYS_LOCAL_KINDS: ReadonlySet<ProviderKind> = new Set([
  'ollama',
  'lmstudio',
]);

/**
 * The JSON shape returned by every provider endpoint.
 *
 * `isLocal` and `enabled` are always booleans here; they are stored as
 * `INTEGER` (0/1) in SQLite and converted by the service.
 */
export interface ProviderDto {
  id: string;
  name: string;
  kind: ProviderKind;
  /** `true` for local runtimes (Ollama, LM Studio). Derived for always-local kinds. */
  isLocal: boolean;
  /** `null` for remote providers that use their default endpoint. */
  baseUrl: string | null;
  /** Whether the provider is active. New providers default to `true`. */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * OpenAPI-annotated response class for a provider resource.
 */
export class ProviderResponseDto implements ProviderDto {
  @ApiProperty({
    description: 'Unique provider identifier (UUIDv7)',
    example: '018f3a9e-0000-7000-8000-000000000001',
  })
  id!: string;

  @ApiProperty({
    description: 'Human-readable display name for the provider',
    example: 'Anthropic',
  })
  name!: string;

  @ApiProperty({
    description: 'Provider kind determining adapter and base URL rules',
    enum: PROVIDER_KINDS,
    example: 'anthropic',
  })
  kind!: ProviderKind;

  @ApiProperty({
    description:
      'Whether this provider runs locally (always true for ollama and lmstudio)',
    example: false,
  })
  isLocal!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Base endpoint URL, or null for hosted providers using their default endpoint',
    example: null,
  })
  baseUrl!: string | null;

  @ApiProperty({
    description: 'Whether this provider is active',
    example: true,
  })
  enabled!: boolean;

  @ApiProperty({
    description: 'Creation timestamp in ISO-8601 UTC format',
    example: '2026-10-20T10:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'Last update timestamp in ISO-8601 UTC format',
    example: '2026-10-20T10:00:00.000Z',
  })
  updatedAt!: string;
}

/**
 * Paginated collection envelope for provider resources.
 */
export class PaginatedProvidersResponseDto implements PaginatedResponse<ProviderResponseDto> {
  @ApiProperty({
    type: [ProviderResponseDto],
    description: 'Items in the current page',
  })
  readonly items!: readonly ProviderResponseDto[];

  @ApiProperty({
    example: 4,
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

/**
 * Body accepted by `POST /api/v1/providers`.
 *
 * ### `baseUrl` rule
 * Required when `kind` is `ollama`, `lmstudio`, or `openai_compatible` because
 * those kinds have no canonical endpoint. For `anthropic`, `openai`, and
 * `google` it is optional and acts as a per-provider URL override (useful for
 * proxies or private deployments).
 *
 * `baseUrl` must be a valid HTTP or HTTPS URL when supplied. Other schemes
 * (e.g. `grpc://`) are rejected with 400.
 *
 * ### `isLocal` rule
 * For `ollama` and `lmstudio` the field is always forced to `true` regardless
 * of what the client sends. For all other kinds the client may set it
 * explicitly; it defaults to `false`.
 *
 * ### `enabled` rule
 * Defaults to `true`: a newly created provider is immediately live. If you
 * want to configure credentials before the provider is used, create it and
 * then `PATCH` `enabled: false`, or create it as disabled from the start.
 *
 * ### Cascade on delete
 * Deleting a provider cascades to:
 * 1. **`models`** — every model belonging to the provider is hard-deleted.
 * 2. **`provider_credentials`** — the encrypted API key (and its nonce) is
 *    destroyed and cannot be recovered.
 * 3. **`agents`** — any agent whose `modelId` pointed at one of those deleted
 *    models has its `modelId` set to `null` (`ON DELETE SET NULL`), leaving it
 *    unable to run until a new model is assigned.
 */
export class CreateProviderDto {
  @ApiProperty({
    example: 'Anthropic Production',
    description: 'Human-readable display name for this provider (1–255 chars)',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @ApiProperty({
    enum: PROVIDER_KINDS,
    example: 'anthropic',
    description: 'Provider protocol/vendor kind',
  })
  @IsEnum(PROVIDER_KINDS, {
    message: `kind must be one of: ${PROVIDER_KINDS.join(', ')}`,
  })
  kind!: ProviderKind;

  /**
   * Required when kind is `ollama`, `lmstudio`, or `openai_compatible`.
   * Optional (override) for `anthropic`, `openai`, and `google`.
   * Must be an http or https URL.
   */
  @ApiPropertyOptional({
    example: 'http://localhost:11434',
    description:
      'Custom or local HTTP(S) base URL. Required when kind is ollama, lmstudio, or openai_compatible; optional override for remote kinds.',
  })
  @ValidateIf(
    (dto: CreateProviderDto) =>
      LOCAL_OR_CUSTOM_KINDS.has(dto.kind) || dto.baseUrl !== undefined,
  )
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_tld: false,
    },
    { message: 'baseUrl must be a valid http or https URL' },
  )
  @IsOptional()
  baseUrl?: string;

  /**
   * Whether this provider connects to a local runtime. Ignored (forced to
   * `true`) when kind is `ollama` or `lmstudio`.
   */
  @ApiPropertyOptional({
    example: false,
    description:
      'Whether this provider targets a local runtime. Forced to true for ollama and lmstudio; defaults to false otherwise.',
  })
  @IsOptional()
  @IsBoolean()
  isLocal?: boolean;

  /**
   * Whether the provider is active immediately after creation.
   * Defaults to `true`.
   */
  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'Whether the provider is active immediately after creation',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/**
 * Body accepted by `PATCH /api/v1/providers/:providerId`.
 *
 * All fields are optional; only supplied fields are changed.
 */
export class UpdateProviderDto {
  @ApiPropertyOptional({
    example: 'Anthropic Staging',
    description: 'Updated display name for the provider (1–255 chars)',
    minLength: 1,
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({
    enum: PROVIDER_KINDS,
    example: 'openai_compatible',
    description: 'Updated provider kind',
  })
  @IsOptional()
  @IsEnum(PROVIDER_KINDS, {
    message: `kind must be one of: ${PROVIDER_KINDS.join(', ')}`,
  })
  kind?: ProviderKind;

  /**
   * Set `null` explicitly to clear the base URL (only valid for
   * non-local kinds). The same validation rules as on create apply.
   */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://api.example.com/v1',
    description:
      'Updated HTTP(S) base URL, or null to clear the override (rejected for ollama, lmstudio, and openai_compatible)',
  })
  @IsOptional()
  @ValidateIf(
    (dto: UpdateProviderDto) =>
      dto.baseUrl !== null && dto.baseUrl !== undefined,
  )
  @IsUrl(
    {
      protocols: ['http', 'https'],
      require_protocol: true,
      require_tld: false,
    },
    { message: 'baseUrl must be a valid http or https URL' },
  )
  baseUrl?: string | null;

  @ApiPropertyOptional({
    example: false,
    description:
      'Updated local-runtime flag (remains forced to true for ollama and lmstudio)',
  })
  @IsOptional()
  @IsBoolean()
  isLocal?: boolean;

  @ApiPropertyOptional({
    example: true,
    description: 'Whether this provider is enabled for model invocation',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/**
 * Query parameters accepted by `GET /api/v1/providers`.
 *
 * Extends the base pagination DTO with provider-specific filters.
 */
export class ListProvidersQueryDto extends PaginationQueryDto {
  /**
   * Filter to a single provider kind, e.g. `?kind=anthropic`.
   */
  @ApiPropertyOptional({
    enum: PROVIDER_KINDS,
    description: 'Filter providers by kind (e.g. anthropic, ollama)',
  })
  @IsOptional()
  @IsEnum(PROVIDER_KINDS, {
    message: `kind must be one of: ${PROVIDER_KINDS.join(', ')}`,
  })
  kind?: ProviderKind;

  /**
   * Filter by enabled state, e.g. `?enabled=true`.
   */
  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter providers by enabled state',
  })
  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  enabled?: boolean;

  /**
   * Filter by local-runtime flag, e.g. `?isLocal=true`.
   */
  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter providers by local-runtime flag',
  })
  @IsOptional()
  @TransformBoolean()
  @IsBoolean()
  isLocal?: boolean;
}

/**
 * Raw row shape returned by SQLite for the providers table.
 *
 * `is_local` and `enabled` are `INTEGER` 0/1, and `kind` is `string` rather
 * than {@link ProviderKind}: SQLite guarantees only its own `CHECK`
 * constraint, so the narrowing happens where a row is mapped.
 */
export interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  is_local: number;
  base_url: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}
