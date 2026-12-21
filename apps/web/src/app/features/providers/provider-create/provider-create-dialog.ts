import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

import {
  isAlwaysLocal,
  MAX_PROVIDER_NAME_LENGTH,
  PROVIDER_KIND_OPTIONS,
  providerBaseUrlPlaceholder,
  requiresBaseUrl,
  type CreateProviderInput,
  type Provider,
  type ProviderKind,
} from '../../../core/api/providers.models';
import { ProvidersService } from '../../../core/api/providers.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { httpUrlValidator, nonBlankValidator } from '../provider-validators';

/**
 * Creates a provider configuration.
 *
 * Credentials and models live on the provider's own page so creation cannot
 * succeed halfway; landing directly on `/providers/:id` lets the user store a
 * key or discover models next.
 */
@Component({
  selector: 'app-provider-create-dialog',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatSlideToggleModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title i18n>New provider</h2>

    @if (saving()) {
      <mat-progress-bar mode="indeterminate" />
    }

    <mat-dialog-content>
      <form class="form" [formGroup]="form" (ngSubmit)="create()">
        <mat-form-field class="form__field">
          <mat-label i18n>Name</mat-label>
          <input
            matInput
            formControlName="name"
            placeholder="Anthropic"
            i18n-placeholder
            [attr.maxlength]="maxNameLength"
            cdkFocusInitial
          />
          @if (form.controls.name.hasError('required')) {
            <mat-error i18n>A name is required.</mat-error>
          }
          @if (form.controls.name.hasError('maxlength')) {
            <mat-error i18n>A name may be at most {{ maxNameLength }} characters.</mat-error>
          }
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Kind</mat-label>
          <mat-select formControlName="kind">
            @for (option of kindOptions; track option.kind) {
              <mat-option [value]="option.kind">{{ option.label }}</mat-option>
            }
          </mat-select>
        </mat-form-field>

        <mat-form-field class="form__field">
          <mat-label i18n>Base URL</mat-label>
          <input
            matInput
            type="url"
            formControlName="baseUrl"
            [placeholder]="baseUrlPlaceholder()"
          />
          @if (baseUrlRequired()) {
            <mat-hint i18n>Required for this provider kind.</mat-hint>
          } @else {
            <mat-hint i18n>Optional override for proxies or custom deployments.</mat-hint>
          }
          @if (form.controls.baseUrl.hasError('required')) {
            <mat-error i18n>A base URL is required for this provider kind.</mat-error>
          }
          @if (form.controls.baseUrl.hasError('httpUrl')) {
            <mat-error i18n>Enter a valid http:// or https:// URL.</mat-error>
          }
        </mat-form-field>

        <div class="form__toggles">
          <mat-slide-toggle formControlName="enabled" i18n>Enabled</mat-slide-toggle>

          <mat-slide-toggle formControlName="isLocal" i18n>Local runtime</mat-slide-toggle>
        </div>

        @if (alwaysLocal()) {
          <p class="form__note" i18n>
            Ollama and LM Studio always run locally, so this flag is fixed on.
          </p>
        }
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
        (click)="create()"
        i18n
      >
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
      min-width: min(28rem, 76vw);
    }

    .form__field {
      width: 100%;
    }

    .form__toggles {
      display: flex;
      align-items: center;
      gap: 1.5rem;
      flex-wrap: wrap;
      padding-top: 0.25rem;
    }

    .form__note {
      margin: 0;
      color: var(--mat-sys-on-surface-variant);
      font-size: 0.75rem;
    }
  `,
})
export class ProviderCreateDialog {
  private readonly providers = inject(ProvidersService);
  private readonly notify = inject(NotificationService);
  private readonly formBuilder = inject(FormBuilder);

  protected readonly dialogRef = inject<MatDialogRef<ProviderCreateDialog, Provider>>(MatDialogRef);

  protected readonly saving = signal(false);
  protected readonly kind = signal<ProviderKind>('anthropic');
  protected readonly kindOptions = PROVIDER_KIND_OPTIONS;
  protected readonly maxNameLength = MAX_PROVIDER_NAME_LENGTH;

  protected readonly baseUrlRequired = computed(() => requiresBaseUrl(this.kind()));
  protected readonly alwaysLocal = computed(() => isAlwaysLocal(this.kind()));
  protected readonly baseUrlPlaceholder = computed(() => providerBaseUrlPlaceholder(this.kind()));

  protected readonly form = this.formBuilder.nonNullable.group({
    name: ['', [nonBlankValidator(), Validators.maxLength(MAX_PROVIDER_NAME_LENGTH)]],
    kind: ['anthropic' as ProviderKind, [Validators.required]],
    baseUrl: ['', [httpUrlValidator()]],
    isLocal: [false],
    enabled: [true],
  });

  constructor() {
    this.applyKindRules(this.form.controls.kind.value);

    this.form.controls.kind.valueChanges.pipe(takeUntilDestroyed()).subscribe((nextKind) => {
      this.kind.set(nextKind);
      this.applyKindRules(nextKind);
    });
  }

  private applyKindRules(kind: ProviderKind): void {
    const baseUrlControl = this.form.controls.baseUrl;
    const isLocalControl = this.form.controls.isLocal;

    if (requiresBaseUrl(kind)) {
      baseUrlControl.setValidators([nonBlankValidator(), httpUrlValidator()]);
    } else {
      baseUrlControl.setValidators([httpUrlValidator()]);
    }
    baseUrlControl.updateValueAndValidity({ emitEvent: false });

    if (isAlwaysLocal(kind)) {
      isLocalControl.setValue(true, { emitEvent: false });
      isLocalControl.disable({ emitEvent: false });
    } else {
      isLocalControl.enable({ emitEvent: false });
    }
  }

  protected create(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const raw = this.form.getRawValue();
    const baseUrl = raw.baseUrl.trim();
    const payload: CreateProviderInput = {
      name: raw.name.trim(),
      kind: raw.kind,
      ...(baseUrl ? { baseUrl } : {}),
      ...(isAlwaysLocal(raw.kind) ? {} : { isLocal: raw.isLocal }),
      enabled: raw.enabled,
    };

    this.saving.set(true);

    this.providers.create(payload).subscribe({
      next: (provider) => {
        this.saving.set(false);
        this.notify.success($localize`:Provider created notification:“${provider.name}” created.`);
        this.dialogRef.close(provider);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(
          error,
          $localize`:Error creating provider:Could not create the provider.`,
        );
      },
    });
  }
}
