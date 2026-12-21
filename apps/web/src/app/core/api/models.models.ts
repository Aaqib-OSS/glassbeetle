import type { PageQuery } from './pagination';

export const MODEL_SOURCES = ['discovered', 'manual'] as const;

export type ModelSource = (typeof MODEL_SOURCES)[number];

/** Matches `RegisterModelDto` / `UpdateModelDto` in the API. */
export const MAX_MODEL_IDENTIFIER_LENGTH = 255;
export const MAX_MODEL_DISPLAY_NAME_LENGTH = 255;

/**
 * A model an agent can run on (`GET /api/v1/models` and
 * `GET /api/v1/providers/:providerId/models`).
 *
 * The provider summary is embedded when listed from the global catalogue, so
 * naming what an agent runs on — "which model, from where" — is one read
 * rather than two.
 */
export interface Model {
  readonly id: string;
  readonly providerId: string;
  readonly modelIdentifier: string;
  readonly displayName: string | null;
  readonly source?: ModelSource;
  readonly contextWindow: number | null;
  readonly defaultTemperature?: number | null;
  readonly defaultMaxTokens?: number | null;
  readonly enabled: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly provider?: {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
  } | null;
}

export interface ModelListQuery extends PageQuery {
  readonly providerId?: string;
  readonly enabled?: boolean;
  readonly source?: ModelSource;
}

export interface ProviderModelListQuery extends PageQuery {
  readonly enabled?: boolean;
  readonly source?: ModelSource;
}

export interface RegisterModelInput {
  readonly modelIdentifier: string;
  readonly displayName: string;
  readonly contextWindow?: number | null;
  readonly defaultTemperature?: number | null;
  readonly defaultMaxTokens?: number | null;
  readonly enabled?: boolean;
}

export interface UpdateModelInput {
  displayName?: string;
  contextWindow?: number | null;
  defaultTemperature?: number | null;
  defaultMaxTokens?: number | null;
  enabled?: boolean;
}

export interface DiscoverModelsInput {
  readonly timeoutMs?: number;
}

/**
 * Reconciliation summary returned by
 * `POST /api/v1/providers/:providerId/models/discover`.
 */
export interface ModelDiscoverySummary {
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly disabled: number;
  readonly models: readonly Model[];
}

/** What to call a model: its display name, or the identifier it is run by. */
export function modelLabel(model: Model): string {
  return model.displayName?.trim() || model.modelIdentifier;
}
