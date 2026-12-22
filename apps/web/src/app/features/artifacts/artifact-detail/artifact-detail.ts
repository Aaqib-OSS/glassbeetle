import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router, RouterLink } from '@angular/router';
import { Subject, catchError, firstValueFrom, forkJoin, map, of, switchMap } from 'rxjs';

import { describeApiError, toApiError, type ApiError } from '../../../core/api/api-error';
import {
  ARTIFACT_TYPES,
  MAX_ARTIFACT_CONTENT_LENGTH,
  MAX_ARTIFACT_FILE_SIZE_BYTES,
  MAX_ARTIFACT_MIME_TYPE_LENGTH,
  MAX_ARTIFACT_RETAINED_VERSIONS,
  MAX_ARTIFACT_TITLE_LENGTH,
  artifactIcon,
  isInlineImageMimeType,
  isInlineTextMimeType,
  type Artifact,
  type ArtifactType,
  type ArtifactVersion,
  type UpdateArtifactInput,
} from '../../../core/api/artifacts.models';
import { ArtifactsService } from '../../../core/api/artifacts.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { AgentRosterService } from '../../../core/workspace/agent-roster.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';
import { confirm } from '../../../shared/confirm-dialog/confirm-dialog';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';

interface LoadResult {
  readonly artifact: Artifact | null;
  readonly versions: readonly ArtifactVersion[];
  readonly versionsError: ApiError | null;
  readonly fetchedText: string | null;
  readonly error: ApiError | null;
}

/**
 * `/artifacts/:artifactId` — one artifact: provenance, content preview or
 * download, file upload, metadata/inline-content editing, and version history.
 *
 * Content display follows the server's security policy (`artifacts-content-policy.ts`):
 * - Inline text is rendered directly;
 * - File-backed artifacts with safe raster image MIME types render via `<img>`;
 * - File-backed artifacts with safe textual MIME types are fetched as text;
 * - Anything else (including `image/svg+xml` and `text/html`) is offered as a
 *   download link rather than rendered in the webview.
 */
@Component({
  selector: 'app-artifact-detail',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatProgressBarModule,
    MatSelectModule,
    MatTooltipModule,
    Panel,
    ReactiveFormsModule,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './artifact-detail.html',
  styleUrl: './artifact-detail.scss',
})
export class ArtifactDetail {
  private readonly artifacts = inject(ArtifactsService);
  private readonly roster = inject(AgentRosterService);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly conversations = inject(ConversationsService);

  /** Bound from the route (`withComponentInputBinding`). */
  readonly artifactId = input.required<string>();

  private readonly loads = new Subject<string>();

  protected readonly artifact = signal<Artifact | null>(null);
  protected readonly versions = signal<readonly ArtifactVersion[]>([]);
  protected readonly versionsError = signal<ApiError | null>(null);
  protected readonly fetchedTextContent = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly uploading = signal(false);
  protected readonly restoringVersion = signal<number | null>(null);
  protected readonly error = signal<ApiError | null>(null);

  protected readonly types = ARTIFACT_TYPES;
  protected readonly maxTitleLength = MAX_ARTIFACT_TITLE_LENGTH;
  protected readonly maxMimeTypeLength = MAX_ARTIFACT_MIME_TYPE_LENGTH;
  protected readonly maxContentLength = MAX_ARTIFACT_CONTENT_LENGTH;
  protected readonly retainedVersionLimit = MAX_ARTIFACT_RETAINED_VERSIONS;

  protected readonly artifactNotFoundTitle = $localize`:Error title:Artifact not found`;
  protected readonly loadArtifactErrorTitle = $localize`:Error title:Could not load this artifact`;
  protected readonly artifactNotFoundText = $localize`:Error message:It may have been deleted in another window.`;

  protected readonly form = this.formBuilder.nonNullable.group({
    title: ['', [Validators.required, Validators.maxLength(MAX_ARTIFACT_TITLE_LENGTH)]],
    type: ['document' as ArtifactType, [Validators.required]],
    mimeType: ['', [Validators.maxLength(MAX_ARTIFACT_MIME_TYPE_LENGTH)]],
    projectId: [''],
    content: ['', [Validators.maxLength(MAX_ARTIFACT_CONTENT_LENGTH)]],
  });

  protected readonly busy = computed(
    () => this.saving() || this.uploading() || this.restoringVersion() !== null,
  );

  protected readonly icon = computed(() => artifactIcon(this.artifact()?.type ?? ''));

  protected readonly agentName = computed(() => {
    const agentId = this.artifact()?.agentId;
    return agentId
      ? (this.roster.agents().find((agent) => agent.id === agentId)?.name ??
          $localize`:Agent fallback:Agent`)
      : null;
  });

  protected readonly projectName = computed(() => {
    const projectId = this.artifact()?.projectId;
    return projectId
      ? (this.conversations.projectName(projectId) ?? $localize`:Project fallback:Project`)
      : null;
  });

  protected readonly fileUrl = computed(() => {
    const artifact = this.artifact();
    return artifact?.hasFile ? this.artifacts.contentUrl(artifact.id) : null;
  });

  protected readonly isImageFile = computed(() => {
    const artifact = this.artifact();
    return Boolean(artifact?.hasFile && isInlineImageMimeType(artifact.mimeType));
  });

  /** Version-tagged image src so an upload or restore refreshes the preview immediately. */
  protected readonly imagePreviewUrl = computed(() => {
    const artifact = this.artifact();
    const url = this.fileUrl();
    return artifact && url ? `${url}?v=${artifact.version}` : null;
  });

  /** Text currently displayed in the content panel (inline or fetched from a textual file). */
  protected readonly displayedText = computed(() => {
    const inline = this.artifact()?.content;
    if (inline) {
      return inline;
    }
    return this.fetchedTextContent();
  });

  constructor() {
    this.loads
      .pipe(
        switchMap((artifactId) =>
          this.artifacts.get(artifactId).pipe(
            switchMap((artifact) => {
              const versions$ = this.artifacts
                .versions(artifactId, {
                  limit: MAX_ARTIFACT_RETAINED_VERSIONS,
                  offset: 0,
                  sort: 'version',
                  order: 'desc',
                })
                .pipe(
                  map((page) => ({ items: page.items, error: null as ApiError | null })),
                  catchError((err: unknown) =>
                    of({ items: [] as readonly ArtifactVersion[], error: toApiError(err) }),
                  ),
                );

              const text$ =
                artifact.hasFile && !artifact.content && isInlineTextMimeType(artifact.mimeType)
                  ? this.artifacts
                      .fetchTextContent(artifactId)
                      .pipe(catchError(() => of<string | null>(null)))
                  : of<string | null>(null);

              return forkJoin({ versions: versions$, fetchedText: text$ }).pipe(
                map(({ versions, fetchedText }): LoadResult => ({
                  artifact,
                  versions: versions.items,
                  versionsError: versions.error,
                  fetchedText,
                  error: null,
                })),
              );
            }),
            catchError((error: unknown) =>
              of<LoadResult>({
                artifact: null,
                versions: [],
                versionsError: null,
                fetchedText: null,
                error: toApiError(error),
              }),
            ),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ artifact, versions, versionsError, fetchedText, error }) => {
        this.artifact.set(artifact);
        this.versions.set(versions);
        this.versionsError.set(versionsError);
        this.fetchedTextContent.set(fetchedText);
        this.error.set(error);
        if (artifact) {
          this.resetForm();
        }
        this.loading.set(false);
      });

    effect(() => this.load(this.artifactId()));
  }

  protected load(artifactId: string): void {
    this.loading.set(true);
    this.error.set(null);
    this.loads.next(artifactId);
  }

  /** Resets the edit form back to the loaded artifact's stored values. */
  protected resetForm(): void {
    const current = this.artifact();
    if (!current) {
      return;
    }

    const type = ARTIFACT_TYPES.includes(current.type as ArtifactType)
      ? (current.type as ArtifactType)
      : 'document';

    this.form.reset({
      title: current.title,
      type,
      mimeType: current.mimeType ?? '',
      projectId: current.projectId ?? '',
      content: current.content ?? '',
    });
  }

  protected save(): void {
    if (this.form.invalid || this.busy()) {
      this.form.markAllAsTouched();
      return;
    }

    const patch = this.buildPatch();

    if (Object.keys(patch).length === 0) {
      this.notify.success($localize`:Artifact save unchanged notification:Nothing to save.`);
      return;
    }

    this.saving.set(true);

    this.artifacts.update(this.artifactId(), patch).subscribe({
      next: (updated) => {
        this.saving.set(false);
        this.artifact.set(updated);
        this.form.markAsPristine();
        this.resetForm();
        this.notify.success($localize`:Artifact save success notification:Artifact saved.`);
        void this.refreshAfterMutation(updated);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(
          error,
          $localize`:Artifact save error notification:Could not save the artifact.`,
        );
      },
    });
  }

  /**
   * Builds the PATCH body with only the fields that changed.
   *
   * Inline `content` is only included for inline-backed artifacts so editing
   * metadata on a file-backed artifact never violates the content/file XOR rule.
   */
  private buildPatch(): UpdateArtifactInput {
    const value = this.form.getRawValue();
    const current = this.artifact();
    const patch: UpdateArtifactInput = {};

    if (!current) {
      return patch;
    }

    const title = value.title.trim();
    if (title !== current.title) {
      patch.title = title;
    }

    if (value.type !== current.type) {
      patch.type = value.type;
    }

    const mimeType = value.mimeType.trim() || null;
    if (mimeType !== (current.mimeType ?? null)) {
      patch.mimeType = mimeType;
    }

    const projectId = value.projectId || null;
    if (projectId !== (current.projectId ?? null)) {
      patch.projectId = projectId;
    }

    if (!current.hasFile && value.content !== (current.content ?? '')) {
      patch.content = value.content;
    }

    return patch;
  }

  protected async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    if (input) {
      input.value = '';
    }

    if (!file || this.busy()) {
      return;
    }

    await this.uploadFile(file);
  }

  protected async uploadFile(file: File): Promise<void> {
    const current = this.artifact();
    if (!current || this.busy()) {
      return;
    }

    if (file.size === 0) {
      this.notify.error(
        new Error('Empty file'),
        $localize`:Empty file upload error:Cannot upload an empty file.`,
      );
      return;
    }

    if (file.size > MAX_ARTIFACT_FILE_SIZE_BYTES) {
      this.notify.error(
        new Error('File too large'),
        $localize`:File too large upload error:File exceeds the 100 MiB upload limit.`,
      );
      return;
    }

    this.uploading.set(true);

    try {
      const updated = await firstValueFrom(this.artifacts.uploadContent(current.id, file));
      this.artifact.set(updated);
      this.resetForm();
      this.notify.success(
        $localize`:Artifact upload success notification:File uploaded as v${updated.version}.`,
      );
      await this.refreshAfterMutation(updated);
    } catch (error) {
      this.notify.error(error, $localize`:Artifact upload error:Could not upload the file.`);
    } finally {
      this.uploading.set(false);
    }
  }

  protected versionContentUrl(version: number): string {
    return this.artifacts.versionContentUrl(this.artifactId(), version);
  }

  protected openVersionAriaLabel(version: number): string {
    return $localize`:Aria label for opening version content:Open content of version ${version}`;
  }

  protected restoreVersionAriaLabel(version: number): string {
    return $localize`:Aria label for restoring version:Restore version ${version}`;
  }

  protected async restore(entry: ArtifactVersion): Promise<void> {
    const current = this.artifact();
    if (!current || this.busy()) {
      return;
    }

    const nextVersion = current.version + 1;
    const confirmed = await confirm(this.dialog, {
      title: $localize`:Restore version dialog title:Restore version ${entry.version}?`,
      message: $localize`:Restore version dialog message:Restoring v${entry.version} copies its content and metadata forward as v${nextVersion}. The current version (v${current.version}) stays in the version history.`,
      confirmLabel: $localize`:Restore version dialog confirm button:Restore`,
    });

    if (!confirmed) {
      return;
    }

    this.restoringVersion.set(entry.version);

    try {
      const restored = await firstValueFrom(
        this.artifacts.restoreVersion(current.id, entry.version),
      );
      this.artifact.set(restored);
      this.resetForm();
      this.notify.success(
        $localize`:Version restored notification:Restored v${entry.version} as v${restored.version}.`,
      );
      await this.refreshAfterMutation(restored);
    } catch (error) {
      this.notify.error(
        error,
        $localize`:Restore version error:Could not restore version ${entry.version}.`,
      );
    } finally {
      this.restoringVersion.set(null);
    }
  }

  /** Reloads version history and any fetched textual file preview after an edit, upload or restore. */
  private async refreshAfterMutation(updated: Artifact): Promise<void> {
    try {
      const page = await firstValueFrom(
        this.artifacts.versions(updated.id, {
          limit: MAX_ARTIFACT_RETAINED_VERSIONS,
          offset: 0,
          sort: 'version',
          order: 'desc',
        }),
      );
      this.versions.set(page.items);
      this.versionsError.set(null);
    } catch (err) {
      this.versionsError.set(toApiError(err));
    }

    if (updated.hasFile && !updated.content && isInlineTextMimeType(updated.mimeType)) {
      try {
        const text = await firstValueFrom(this.artifacts.fetchTextContent(updated.id));
        this.fetchedTextContent.set(text);
      } catch {
        this.fetchedTextContent.set(null);
      }
    } else {
      this.fetchedTextContent.set(null);
    }
  }

  protected async copy(): Promise<void> {
    const content = this.displayedText();
    if (!content) {
      return;
    }

    try {
      await navigator.clipboard.writeText(content);
      this.notify.success($localize`:Success notification:Copied.`);
    } catch (error) {
      this.notify.error(error, $localize`:Error notification:Could not copy to the clipboard.`);
    }
  }

  protected async remove(): Promise<void> {
    const artifact = this.artifact();
    if (!artifact) {
      return;
    }

    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete artifact dialog title:Delete artifact?`,
      message: $localize`:Delete artifact dialog message:“${artifact.title}” and every stored version of it will be deleted. This cannot be undone.`,
      confirmLabel: $localize`:Delete artifact dialog confirm button:Delete`,
    });

    if (!confirmed) {
      return;
    }

    try {
      await firstValueFrom(this.artifacts.remove(artifact.id));
      this.notify.success($localize`:Success notification:Artifact deleted.`);
      void this.router.navigate(['/artifacts']);
    } catch (error) {
      this.notify.error(error, $localize`:Error notification:Could not delete the artifact.`);
    }
  }

  protected describe(error: ApiError): string {
    return describeApiError(error);
  }
}
