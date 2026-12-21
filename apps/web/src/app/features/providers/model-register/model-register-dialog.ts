import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

import { describeApiError, toApiError } from '../../../core/api/api-error';
import {
  MAX_MODEL_DISPLAY_NAME_LENGTH,
  MAX_MODEL_IDENTIFIER_LENGTH,
  type Model,
  type RegisterModelInput,
} from '../../../core/api/models.models';
import { ProvidersService } from '../../../core/api/providers.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import {
  nonBlankValidator,
  optionalIntMinValidator,
  optionalNumberMinValidator,
} from '../provider-validators';

export interface ModelRegisterDialogData {
  readonly providerId: string;
  readonly providerName: string;
}

/**
 * Manually registers a model under a provider (`POST /providers/:id/models`).
 *
 * Keeps conflict errors (409) inline next to the form so the user can adjust
 * the model identifier without re-typing the rest of the fields.
 */
@Component({
  selector: 'app-model-register-dialog',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title i18n>Register model</h2>

    @if (saving()) {
      <mat-progress-bar mode="indeterminate" />
    }

    <mat-dialog-content>
      <p class="intro" i18n>
        Add a model manually to {{ data.providerName }}. Its identifier must match the exact name
        the provider API expects.
      </p>

      @if (submitError(); as message) {
        <p class="error-banner" role="alert">{{ message }}</p>
      }

      <form class="form" [formGroup]="form" (ngSubmit)="register()">
        <mat-form-field class="form__field">
          <mat-label i18n>Model identifier</mat-label>
          <input
            matInput
            class="mono"
            formControlName="modelIdentifier"
            placeholder="claude-sonnet-5"
            i18n-placeholder
            [attr.maxlength]="maxIdentifierLength"
            cdkFocusInitial
          />
          <mat-hint i18n>Sent verbatim to the provider (e.g. qwen2.5:14b).</mat-hint>
          @if (form.controls.modelIdentifier.hasError('required')) {
            <mat-error i18n>A model identifier is required.</mat-error>
          }
          @if (form.controls.modelIdentifier.hasError('maxlength')) {
            <mat-error i18n>
              A model identifier may be at most {{ maxIdentifierLength }} characters.
            </mat-error>
          }
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Display name</mat-label>
          <input
            matInput
            formControlName="displayName"
            placeholder="Claude Sonnet 5"
            i18n-placeholder
            [attr.maxlength]="maxDisplayNameLength"
          />
          @if (form.controls.displayName.hasError('required')) {
            <mat-error i18n>A display name is required.</mat-error>
          }
          @if (form.controls.displayName.hasError('maxlength')) {
            <mat-error i18n>
              A display name may be at most {{ maxDisplayNameLength }} characters.
            </mat-error>
          }
        </mat-form-field>

        <div class="form__row">
          <mat-form-field class="form__col">
            <mat-label i18n>Context window</mat-label>
            <input
              matInput
              type="number"
              min="1"
              step="1"
              formControlName="contextWindow"
              placeholder="200000"
            />
            <mat-hint i18n>Optional tokens</mat-hint>
            @if (form.controls.contextWindow.hasError('intMin')) {
              <mat-error i18n>Must be a whole number of at least 1.</mat-error>
            }
          </mat-form-field>

          <mat-form-field class="form__col">
            <mat-label i18n>Default temperature</mat-label>
            <input
              matInput
              type="number"
              min="0"
              step="0.1"
              formControlName="defaultTemperature"
              placeholder="0.7"
            />
            <mat-hint i18n>Optional</mat-hint>
            @if (form.controls.defaultTemperature.hasError('numberMin')) {
              <mat-error i18n>Must be 0 or greater.</mat-error>
            }
          </mat-form-field>

          <mat-form-field class="form__col">
            <mat-label i18n>Default max tokens</mat-label>
            <input
              matInput
              type="number"
              min="1"
              step="1"
              formControlName="defaultMaxTokens"
              placeholder="4096"
            />
            <mat-hint i18n>Optional</mat-hint>
            @if (form.controls.defaultMaxTokens.hasError('intMin')) {
              <mat-error i18n>Must be a whole number of at least 1.</mat-error>
            }
          </mat-form-field>
        </div>

        <mat-slide-toggle formControlName="enabled" i18n>Enabled</mat-slide-toggle>
      </form>
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton type="button" [disabled]="saving()" (click)="dialogRef.close()" i18n>
        Cancel
      </button>
      <button
        matButton="filled"
        type="button"
        [disabled]="saving() || form.invalid"
        (click)="register()"
        i18n
      >
        <mat-icon>add</mat-icon>
        Register
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .intro {
      margin: 0 0 0.75rem;
      color: var(--mat-sys-on-surface-variant);
      font-size: 0.8125rem;
    }

    .error-banner {
      margin: 0 0 0.75rem;
      padding: 0.5rem 0.75rem;
      border: 1px solid color-mix(in srgb, var(--mat-sys-error) 35%, transparent);
      border-radius: 6px;
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-error);
      font-size: 0.8125rem;
    }

    .form {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      min-width: min(30rem, 78vw);
    }

    .form__field {
      width: 100%;
    }

    .form__row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.625rem;

      @media (max-width: 36rem) {
        grid-template-columns: 1fr;
      }
    }

    .form__col {
      width: 100%;
    }
  `,
})
export class ModelRegisterDialog {
  private readonly providers = inject(ProvidersService);
  private readonly notify = inject(NotificationService);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly data = inject<ModelRegisterDialogData>(MAT_DIALOG_DATA);
  protected readonly dialogRef = inject<MatDialogRef<ModelRegisterDialog, Model>>(MatDialogRef);

  protected readonly saving = signal(false);
  protected readonly submitError = signal<string | null>(null);
  protected readonly maxIdentifierLength = MAX_MODEL_IDENTIFIER_LENGTH;
  protected readonly maxDisplayNameLength = MAX_MODEL_DISPLAY_NAME_LENGTH;

  protected readonly form = this.formBuilder.nonNullable.group({
    modelIdentifier: ['', [nonBlankValidator(), Validators.maxLength(MAX_MODEL_IDENTIFIER_LENGTH)]],
    displayName: ['', [nonBlankValidator(), Validators.maxLength(MAX_MODEL_DISPLAY_NAME_LENGTH)]],
    contextWindow: ['', [optionalIntMinValidator(1)]],
    defaultTemperature: ['', [optionalNumberMinValidator(0)]],
    defaultMaxTokens: ['', [optionalIntMinValidator(1)]],
    enabled: [true],
  });

  protected register(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const raw = this.form.getRawValue();
    const modelIdentifier = raw.modelIdentifier.trim();
    const payload: RegisterModelInput = {
      modelIdentifier,
      displayName: raw.displayName.trim(),
      enabled: raw.enabled,
      ...(parseOptionalNumber(raw.contextWindow) !== undefined
        ? { contextWindow: parseOptionalNumber(raw.contextWindow) }
        : {}),
      ...(parseOptionalNumber(raw.defaultTemperature) !== undefined
        ? { defaultTemperature: parseOptionalNumber(raw.defaultTemperature) }
        : {}),
      ...(parseOptionalNumber(raw.defaultMaxTokens) !== undefined
        ? { defaultMaxTokens: parseOptionalNumber(raw.defaultMaxTokens) }
        : {}),
    };

    this.saving.set(true);
    this.submitError.set(null);

    this.providers.registerModel(this.data.providerId, payload).subscribe({
      next: (model) => {
        this.saving.set(false);
        this.notify.success(
          $localize`:Model registered notification:“${model.displayName ?? model.modelIdentifier}” registered.`,
        );
        this.dialogRef.close(model);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        const apiError = toApiError(error);
        if (apiError.status === 409) {
          this.submitError.set(
            $localize`:Duplicate model conflict message:A model with identifier “${modelIdentifier}” is already registered for this provider.`,
          );
          return;
        }

        const description = describeApiError(apiError);
        this.submitError.set(
          description || $localize`:Error registering model:Could not register the model.`,
        );
      },
    });
  }
}

function parseOptionalNumber(value: string | number | null | undefined): number | undefined {
  if (value === null || value === undefined || String(value).trim() === '') {
    return undefined;
  }

  return Number(value);
}
