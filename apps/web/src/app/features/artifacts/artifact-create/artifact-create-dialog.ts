import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';

import {
  ARTIFACT_TYPES,
  MAX_ARTIFACT_CONTENT_LENGTH,
  MAX_ARTIFACT_MIME_TYPE_LENGTH,
  MAX_ARTIFACT_TITLE_LENGTH,
  type Artifact,
  type ArtifactType,
  type CreateArtifactInput,
} from '../../../core/api/artifacts.models';
import { ArtifactsService } from '../../../core/api/artifacts.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { ConversationsService } from '../../../core/workspace/conversations.service';

/**
 * Creates a new artifact with inline text content (`POST /api/v1/artifacts`).
 *
 * `filePath` is never exposed: the server rejects client-supplied file paths,
 * and file-backed artifacts are populated by uploading via
 * `PUT /api/v1/artifacts/:artifactId/content` on the detail page.
 */
@Component({
  selector: 'app-artifact-create-dialog',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title i18n>New artifact</h2>

    @if (saving()) {
      <mat-progress-bar mode="indeterminate" />
    }

    <mat-dialog-content>
      <form class="form" [formGroup]="form" (ngSubmit)="create()">
        <mat-form-field class="form__field">
          <mat-label i18n>Title</mat-label>
          <input
            matInput
            formControlName="title"
            [attr.maxlength]="maxTitleLength"
            placeholder="Architecture Specification"
            i18n-placeholder
            cdkFocusInitial
          />
          @if (form.controls.title.hasError('required')) {
            <mat-error i18n>A title is required.</mat-error>
          }
          @if (form.controls.title.hasError('maxlength')) {
            <mat-error i18n>A title may be at most {{ maxTitleLength }} characters.</mat-error>
          }
        </mat-form-field>

        <div class="form__row">
          <mat-form-field class="form__field">
            <mat-label i18n>Type</mat-label>
            <mat-select formControlName="type">
              @for (type of types; track type) {
                <mat-option [value]="type">{{ type }}</mat-option>
              }
            </mat-select>
          </mat-form-field>

          <mat-form-field class="form__field">
            <mat-label i18n>MIME type</mat-label>
            <input
              matInput
              formControlName="mimeType"
              [attr.maxlength]="maxMimeTypeLength"
              placeholder="text/markdown"
              i18n-placeholder
            />
            <mat-hint i18n>Optional (e.g. text/markdown, application/json).</mat-hint>
            @if (form.controls.mimeType.hasError('maxlength')) {
              <mat-error i18n>
                A MIME type may be at most {{ maxMimeTypeLength }} characters.
              </mat-error>
            }
          </mat-form-field>
        </div>

        <mat-form-field class="form__field">
          <mat-label i18n>Project</mat-label>
          <mat-select formControlName="projectId">
            <mat-option value="" i18n>Unfiled</mat-option>
            @for (project of conversations.projects(); track project.id) {
              <mat-option [value]="project.id">{{ project.name }}</mat-option>
            }
          </mat-select>
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Content</mat-label>
          <textarea
            matInput
            formControlName="content"
            rows="6"
            [attr.maxlength]="maxContentLength"
            placeholder="# Overview"
            i18n-placeholder
          ></textarea>
          <mat-hint i18n>
            Inline text content. To back this artifact with a file instead, upload it on the next
            screen.
          </mat-hint>
          @if (form.controls.content.hasError('required')) {
            <mat-error i18n>Content is required.</mat-error>
          }
          @if (form.controls.content.hasError('maxlength')) {
            <mat-error i18n>Content may be at most {{ maxContentLength }} characters.</mat-error>
          }
        </mat-form-field>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton [disabled]="saving()" (click)="dialogRef.close()" i18n>Cancel</button>
      <button matButton="filled" [disabled]="saving() || form.invalid" (click)="create()" i18n>
        <mat-icon>add</mat-icon>
        Create
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .form {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding-top: 0.5rem;
      min-width: min(32rem, 75vw);
    }

    .form__row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.75rem;

      @media (max-width: 36rem) {
        grid-template-columns: 1fr;
      }
    }

    .form__field {
      width: 100%;
    }

    textarea {
      font-family: var(--gb-font-mono);
      font-size: 0.8125rem;
      line-height: 1.5;
    }
  `,
})
export class ArtifactCreateDialog {
  private readonly artifacts = inject(ArtifactsService);
  private readonly notify = inject(NotificationService);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly conversations = inject(ConversationsService);
  protected readonly dialogRef = inject<MatDialogRef<ArtifactCreateDialog, Artifact>>(MatDialogRef);

  protected readonly saving = signal(false);
  protected readonly types = ARTIFACT_TYPES;
  protected readonly maxTitleLength = MAX_ARTIFACT_TITLE_LENGTH;
  protected readonly maxMimeTypeLength = MAX_ARTIFACT_MIME_TYPE_LENGTH;
  protected readonly maxContentLength = MAX_ARTIFACT_CONTENT_LENGTH;

  protected readonly form = this.formBuilder.nonNullable.group({
    title: ['', [Validators.required, Validators.maxLength(MAX_ARTIFACT_TITLE_LENGTH)]],
    type: ['document' as ArtifactType, [Validators.required]],
    mimeType: ['', [Validators.maxLength(MAX_ARTIFACT_MIME_TYPE_LENGTH)]],
    projectId: [''],
    content: ['', [Validators.required, Validators.maxLength(MAX_ARTIFACT_CONTENT_LENGTH)]],
  });

  protected create(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const raw = this.form.getRawValue();
    const title = raw.title.trim();
    if (!title) {
      this.form.controls.title.setErrors({ required: true });
      return;
    }

    const mimeType = raw.mimeType.trim() || null;
    const projectId = raw.projectId || null;

    const payload: CreateArtifactInput = {
      title,
      type: raw.type,
      content: raw.content,
      ...(mimeType ? { mimeType } : {}),
      ...(projectId ? { projectId } : {}),
    };

    this.saving.set(true);

    this.artifacts.create(payload).subscribe({
      next: (artifact) => {
        this.saving.set(false);
        this.notify.success($localize`:Artifact created notification:“${artifact.title}” created.`);
        this.dialogRef.close(artifact);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(
          error,
          $localize`:Error creating artifact:Could not create the artifact.`,
        );
      },
    });
  }
}
