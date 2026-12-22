import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { ApiClient } from './api-base';
import type {
  Artifact,
  ArtifactListQuery,
  ArtifactVersion,
  ArtifactVersionListQuery,
  CreateArtifactInput,
  UpdateArtifactInput,
} from './artifacts.models';
import { toHttpParams } from './http-params';
import type { PaginatedResponse } from './pagination';

/** `/api/v1/artifacts` — artifacts, their file content, and their version history. */
@Injectable({ providedIn: 'root' })
export class ArtifactsService extends ApiClient {
  /** One page of artifacts, without their inline content. */
  list(query: ArtifactListQuery = {}): Observable<PaginatedResponse<Artifact>> {
    return this.http.get<PaginatedResponse<Artifact>>(this.url('/artifacts'), {
      params: toHttpParams({ ...query }),
    });
  }

  /** One artifact, with its inline text content when it has any. */
  get(artifactId: string): Observable<Artifact> {
    return this.http.get<Artifact>(this.url(`/artifacts/${artifactId}`));
  }

  /** Creates a new artifact with inline text content. */
  create(input: CreateArtifactInput): Observable<Artifact> {
    return this.http.post<Artifact>(this.url('/artifacts'), input);
  }

  /**
   * Partially updates an artifact's metadata or inline content.
   *
   * Modifying fields bumps the version counter and snapshots the prior state.
   */
  update(artifactId: string, input: UpdateArtifactInput): Observable<Artifact> {
    return this.http.patch<Artifact>(this.url(`/artifacts/${artifactId}`), input);
  }

  /** Permanently deletes an artifact, all stored versions, and backing files. */
  remove(artifactId: string): Observable<void> {
    return this.http.delete<void>(this.url(`/artifacts/${artifactId}`));
  }

  /** Where an artifact's active content (inline text or stored file) is served from. */
  contentUrl(artifactId: string): string {
    return this.url(`/artifacts/${artifactId}/content`);
  }

  /** Fetches the active content as plain text for safe textual file-backed artifacts. */
  fetchTextContent(artifactId: string): Observable<string> {
    return this.http.get(this.contentUrl(artifactId), { responseType: 'text' });
  }

  /**
   * Uploads a file to back this artifact (`PUT /api/v1/artifacts/:artifactId/content`).
   *
   * Replaces existing content/file, bumps the version, and snapshots the previous state.
   */
  uploadContent(artifactId: string, file: File): Observable<Artifact> {
    const body = new FormData();
    body.append('file', file);
    return this.http.put<Artifact>(this.contentUrl(artifactId), body);
  }

  /** Lists historical versions for an artifact, newest first by default. */
  versions(
    artifactId: string,
    query: ArtifactVersionListQuery = {},
  ): Observable<PaginatedResponse<ArtifactVersion>> {
    return this.http.get<PaginatedResponse<ArtifactVersion>>(
      this.url(`/artifacts/${artifactId}/versions`),
      { params: toHttpParams({ ...query }) },
    );
  }

  /** Retrieves metadata and inline content for a single historical version. */
  getVersion(artifactId: string, version: number): Observable<ArtifactVersion> {
    return this.http.get<ArtifactVersion>(this.url(`/artifacts/${artifactId}/versions/${version}`));
  }

  /** Where a specific historical version's content is served from. */
  versionContentUrl(artifactId: string, version: number): string {
    return this.url(`/artifacts/${artifactId}/versions/${version}/content`);
  }

  /**
   * Rolls forward to restore a historical version.
   *
   * Creates a new active version with the historical version's content and
   * metadata while archiving the current state in the version history.
   */
  restoreVersion(artifactId: string, version: number): Observable<Artifact> {
    return this.http.post<Artifact>(
      this.url(`/artifacts/${artifactId}/versions/${version}/restore`),
      {},
    );
  }
}
