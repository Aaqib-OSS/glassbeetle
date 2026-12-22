import type { PageQuery } from './pagination';

/** The classifications `artifacts.type` holds. */
export const ARTIFACT_TYPES = ['document', 'code', 'file', 'structured'] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

/** Fields `GET /api/v1/artifacts` accepts for `sort`. */
export const ARTIFACT_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'title',
  'type',
  'version',
  'id',
] as const;
export type ArtifactSortField = (typeof ARTIFACT_SORT_FIELDS)[number];

/** Fields `GET /api/v1/artifacts/:artifactId/versions` accepts for `sort`. */
export const ARTIFACT_VERSION_SORT_FIELDS = [
  'version',
  'createdAt',
  'title',
  'type',
  'id',
] as const;
export type ArtifactVersionSortField = (typeof ARTIFACT_VERSION_SORT_FIELDS)[number];

/** Longest artifact title the API accepts. */
export const MAX_ARTIFACT_TITLE_LENGTH = 200;

/** Longest MIME type string the API accepts. */
export const MAX_ARTIFACT_MIME_TYPE_LENGTH = 100;

/** Longest inline text content the API accepts. */
export const MAX_ARTIFACT_CONTENT_LENGTH = 100_000;

/** Maximum uploaded file size enforced by `PUT /api/v1/artifacts/:artifactId/content` (100 MiB). */
export const MAX_ARTIFACT_FILE_SIZE_BYTES = 100 * 1024 * 1024;

/** Maximum number of historical versions retained server-side per artifact. */
export const MAX_ARTIFACT_RETAINED_VERSIONS = 20;

/**
 * Raster image MIME types the server's content policy serves inline.
 *
 * `image/svg+xml` is intentionally absent: the server demotes SVGs to
 * `application/octet-stream` with `Content-Disposition: attachment` to prevent
 * stored XSS, and the UI follows that decision rather than rendering them.
 */
export const SAFE_INLINE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/x-icon',
]);

/**
 * Textual MIME types the server's content policy serves inline.
 *
 * Mirrors `SAFE_INLINE_MIME_TYPES` in `apps/api/src/modules/artifacts/artifacts-content-policy.ts`.
 */
export const SAFE_INLINE_TEXT_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/css',
  'application/json',
  'application/ld+json',
  'application/yaml',
  'text/yaml',
  'text/x-yaml',
  'application/x-yaml',
]);

/** Strips optional parameters (such as `; charset=utf-8`) and lowercases a MIME type. */
function normalizeMimeType(mimeType: string | null | undefined): string {
  return (mimeType?.split(';')[0] ?? '').trim().toLowerCase();
}

/** True when the server will serve this MIME type inline as a raster image. */
export function isInlineImageMimeType(mimeType: string | null | undefined): boolean {
  return SAFE_INLINE_IMAGE_MIME_TYPES.has(normalizeMimeType(mimeType));
}

/** True when the server will serve this MIME type inline as safe text. */
export function isInlineTextMimeType(mimeType: string | null | undefined): boolean {
  return SAFE_INLINE_TEXT_MIME_TYPES.has(normalizeMimeType(mimeType));
}

/**
 * Something an agent or user produced (`GET /api/v1/artifacts/:artifactId`).
 *
 * All three references are nullable: an artifact survives the chat it came
 * from, the agent that wrote it and the project it was filed under, with the
 * reference cleared. `content` is only present on a single read — a list
 * carries the metadata and leaves the body to be asked for.
 */
export interface Artifact {
  readonly id: string;
  readonly projectId: string | null;
  readonly chatId: string | null;
  readonly agentId: string | null;
  readonly title: string;
  readonly type: string;
  readonly mimeType: string | null;
  readonly content?: string | null;
  readonly hasFile: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Historical version snapshot (`GET /api/v1/artifacts/:artifactId/versions`).
 *
 * `content` is present on a single version retrieval and omitted from list
 * items, mirroring {@link Artifact}.
 */
export interface ArtifactVersion {
  readonly id: string;
  readonly artifactId: string;
  readonly version: number;
  readonly title: string;
  readonly type: string;
  readonly mimeType: string | null;
  readonly content?: string | null;
  readonly hasFile: boolean;
  readonly createdAt: string;
}

/**
 * Body for `POST /api/v1/artifacts`.
 *
 * `filePath` is intentionally omitted: it is server-managed and rejected by the
 * API. File-backed artifacts are created with inline text first and then
 * populated via `PUT /api/v1/artifacts/:artifactId/content`.
 */
export interface CreateArtifactInput {
  title: string;
  type: ArtifactType;
  content: string;
  mimeType?: string | null;
  projectId?: string | null;
  chatId?: string | null;
  agentId?: string | null;
}

/**
 * Body for `PATCH /api/v1/artifacts/:artifactId`.
 *
 * An omitted key leaves the field untouched; an explicit `null` clears nullable
 * fields (`mimeType`, `projectId`, `chatId`, `agentId`).
 */
export interface UpdateArtifactInput {
  title?: string;
  type?: ArtifactType;
  mimeType?: string | null;
  content?: string | null;
  projectId?: string | null;
  chatId?: string | null;
  agentId?: string | null;
}

/**
 * Filters for `GET /api/v1/artifacts`.
 *
 * Each reference filter accepts the literal `'null'` for artifacts that have
 * none. `search` is a substring match on the title.
 */
export interface ArtifactListQuery extends PageQuery {
  readonly projectId?: string;
  readonly chatId?: string;
  readonly agentId?: string;
  readonly type?: string;
  readonly search?: string;
  readonly title?: string;
}

/** Pagination and sorting options for `GET /api/v1/artifacts/:artifactId/versions`. */
export type ArtifactVersionListQuery = PageQuery;

/** The icon an artifact of this type is listed with. */
export function artifactIcon(type: string): string {
  switch (type) {
    case 'code':
      return 'code';
    case 'structured':
      return 'data_object';
    case 'file':
      return 'draft';
    default:
      return 'description';
  }
}
