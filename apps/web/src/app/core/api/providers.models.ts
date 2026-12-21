import type { PageQuery } from './pagination';

/**
 * The six provider kinds accepted by `POST /api/v1/providers` and
 * `PATCH /api/v1/providers/:providerId`, matching `PROVIDER_KINDS` on the API.
 */
export const PROVIDER_KINDS = [
  'anthropic',
  'openai',
  'google',
  'ollama',
  'lmstudio',
  'openai_compatible',
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/**
 * Kinds that have no canonical endpoint and therefore require a `baseUrl`.
 *
 * Mirrors `LOCAL_OR_CUSTOM_KINDS` in `apps/api/src/modules/providers/dto/provider.dto.ts`.
 */
export const LOCAL_OR_CUSTOM_KINDS: ReadonlySet<ProviderKind> = new Set([
  'ollama',
  'lmstudio',
  'openai_compatible',
]);

/**
 * Kinds that are always local runtimes (`isLocal` is forced to `true` server-side).
 *
 * Mirrors `ALWAYS_LOCAL_KINDS` in `apps/api/src/modules/providers/dto/provider.dto.ts`.
 */
export const ALWAYS_LOCAL_KINDS: ReadonlySet<ProviderKind> = new Set(['ollama', 'lmstudio']);

/** Matches `CreateProviderDto` / `UpdateProviderDto` in the API. */
export const MAX_PROVIDER_NAME_LENGTH = 255;

/** Matches `CREDENTIAL_MAX_LENGTH` in `SetCredentialDto`. */
export const MAX_CREDENTIAL_LENGTH = 4096;

export interface ProviderKindMeta {
  readonly kind: ProviderKind;
  readonly label: string;
  readonly baseUrlPlaceholder: string;
}

export const PROVIDER_KIND_OPTIONS: readonly ProviderKindMeta[] = [
  {
    kind: 'anthropic',
    label: 'Anthropic',
    baseUrlPlaceholder: 'https://api.anthropic.com',
  },
  {
    kind: 'openai',
    label: 'OpenAI',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
  },
  {
    kind: 'google',
    label: 'Google',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com',
  },
  {
    kind: 'ollama',
    label: 'Ollama',
    baseUrlPlaceholder: 'http://localhost:11434',
  },
  {
    kind: 'lmstudio',
    label: 'LM Studio',
    baseUrlPlaceholder: 'http://localhost:1234/v1',
  },
  {
    kind: 'openai_compatible',
    label: $localize`:Provider kind label:OpenAI-compatible`,
    baseUrlPlaceholder: 'https://api.example.com/v1',
  },
];

export function requiresBaseUrl(kind: ProviderKind): boolean {
  return LOCAL_OR_CUSTOM_KINDS.has(kind);
}

export function isAlwaysLocal(kind: ProviderKind): boolean {
  return ALWAYS_LOCAL_KINDS.has(kind);
}

export function providerKindLabel(kind: ProviderKind): string {
  return PROVIDER_KIND_OPTIONS.find((option) => option.kind === kind)?.label ?? kind;
}

export function providerBaseUrlPlaceholder(kind: ProviderKind): string {
  return (
    PROVIDER_KIND_OPTIONS.find((option) => option.kind === kind)?.baseUrlPlaceholder ??
    'https://api.example.com/v1'
  );
}

/**
 * One configured AI provider (`GET /api/v1/providers/:providerId`).
 *
 * A provider stores connection configuration only; credentials live behind
 * `/providers/:providerId/credential` and are never embedded here.
 */
export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly kind: ProviderKind;
  readonly isLocal: boolean;
  readonly baseUrl: string | null;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateProviderInput {
  readonly name: string;
  readonly kind: ProviderKind;
  readonly baseUrl?: string;
  readonly isLocal?: boolean;
  readonly enabled?: boolean;
}

export interface UpdateProviderInput {
  name?: string;
  kind?: ProviderKind;
  baseUrl?: string | null;
  isLocal?: boolean;
  enabled?: boolean;
}

export interface ProviderListQuery extends PageQuery {
  readonly kind?: ProviderKind;
  readonly enabled?: boolean;
  readonly isLocal?: boolean;
}

/**
 * Credential metadata returned by `GET` and `PUT /api/v1/providers/:providerId/credential`.
 *
 * The plaintext secret is never returned by the API; `maskedPreview` is the
 * only representation that exists client-side.
 */
export interface ProviderCredential {
  readonly providerId: string;
  readonly configured: boolean;
  readonly maskedPreview: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
