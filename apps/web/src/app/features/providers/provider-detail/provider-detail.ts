import { Component, OnDestroy, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom, forkJoin } from 'rxjs';

import { describeApiError, toApiError, type ApiError } from '../../../core/api/api-error';
import {
  modelLabel,
  type Model,
  type ModelDiscoverySummary,
} from '../../../core/api/models.models';
import { ModelsService } from '../../../core/api/models.service';
import {
  isAlwaysLocal,
  MAX_CREDENTIAL_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
  PROVIDER_KIND_OPTIONS,
  providerBaseUrlPlaceholder,
  providerKindLabel,
  requiresBaseUrl,
  type Provider,
  type ProviderCredential,
  type ProviderKind,
  type UpdateProviderInput,
} from '../../../core/api/providers.models';
import { ProvidersService } from '../../../core/api/providers.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { ModelCatalogService } from '../../../core/workspace/model-catalog.service';
import { confirm } from '../../../shared/confirm-dialog/confirm-dialog';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';
import {
  ModelRegisterDialog,
  type ModelRegisterDialogData,
} from '../model-register/model-register-dialog';
import { httpUrlValidator, nonBlankValidator } from '../provider-validators';

/**
 * One provider: its encrypted credential metadata, its models (discovered or
 * manually registered), and its connection settings.
 *
 * Security note: plaintext API keys never enter a component signal, URL, log,
 * or error message. The credential form control is wiped immediately once a
 * write finishes, on cancel, and on destroy.
 */
@Component({
  selector: 'app-provider-detail',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatTooltipModule,
    Panel,
    ReactiveFormsModule,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './provider-detail.html',
  styleUrl: './provider-detail.scss',
})
export class ProviderDetail implements OnDestroy {
  private readonly providers = inject(ProvidersService);
  private readonly modelsApi = inject(ModelsService);
  private readonly catalog = inject(ModelCatalogService);
  private readonly notify = inject(NotificationService);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly formBuilder = inject(FormBuilder);

  /** Bound from the route (`withComponentInputBinding`). */
  readonly providerId = input.required<string>();

  protected readonly provider = signal<Provider | null>(null);
  protected readonly credential = signal<ProviderCredential | null>(null);
  protected readonly models = signal<readonly Model[]>([]);

  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<ApiError | null>(null);

  protected readonly editingCredential = signal(false);
  protected readonly savingCredential = signal(false);

  protected readonly discovering = signal(false);
  protected readonly discoverySummary = signal<ModelDiscoverySummary | null>(null);
  protected readonly discoveryError = signal<string | null>(null);
  protected readonly modelBusyId = signal<string | null>(null);

  protected readonly kindOptions = PROVIDER_KIND_OPTIONS;
  protected readonly maxNameLength = MAX_PROVIDER_NAME_LENGTH;
  protected readonly maxCredentialLength = MAX_CREDENTIAL_LENGTH;

  protected readonly selectedKind = signal<ProviderKind>('anthropic');
  protected readonly baseUrlRequired = computed(() => requiresBaseUrl(this.selectedKind()));
  protected readonly alwaysLocal = computed(() => isAlwaysLocal(this.selectedKind()));
  protected readonly baseUrlPlaceholder = computed(() =>
    providerBaseUrlPlaceholder(this.selectedKind()),
  );

  /**
   * Transient input for setting or replacing a credential.
   * Never echoed, never logged, and wiped as soon as submission completes.
   */
  protected readonly credentialControl = new FormControl('', {
    nonNullable: true,
    validators: [nonBlankValidator(), Validators.maxLength(MAX_CREDENTIAL_LENGTH)],
  });

  protected readonly form = this.formBuilder.nonNullable.group({
    name: ['', [nonBlankValidator(), Validators.maxLength(MAX_PROVIDER_NAME_LENGTH)]],
    kind: ['anthropic' as ProviderKind, [Validators.required]],
    baseUrl: ['', [httpUrlValidator()]],
    isLocal: [false],
    enabled: [true],
  });

  constructor() {
    this.form.controls.kind.valueChanges.pipe(takeUntilDestroyed()).subscribe((nextKind) => {
      this.selectedKind.set(nextKind);
      this.applyKindRules(nextKind);
    });

    effect(() => this.load(this.providerId()));
  }

  ngOnDestroy(): void {
    this.credentialControl.reset('');
  }

  protected load(providerId: string): void {
    this.loading.set(true);
    this.error.set(null);
    this.discoverySummary.set(null);
    this.discoveryError.set(null);
    this.editingCredential.set(false);
    this.credentialControl.reset('');

    forkJoin({
      provider: this.providers.get(providerId),
      credential: this.providers.getCredential(providerId),
      models: this.providers.listModels(providerId, { limit: 100 }),
    }).subscribe({
      next: ({ provider, credential, models }) => {
        this.provider.set(provider);
        this.credential.set(credential);
        this.models.set(models.items);
        this.reset();
        this.loading.set(false);
      },
      error: (error: unknown) => {
        this.provider.set(null);
        this.credential.set(null);
        this.models.set([]);
        this.error.set(toApiError(error));
        this.loading.set(false);
      },
    });
  }

  protected kindLabel(kind: ProviderKind): string {
    return providerKindLabel(kind);
  }

  protected displayModelLabel(model: Model): string {
    return modelLabel(model);
  }

  protected toggleModelAriaLabel(model: Model): string {
    const label = modelLabel(model);
    return model.enabled
      ? $localize`:Aria label to disable model:Disable ${label}`
      : $localize`:Aria label to enable model:Enable ${label}`;
  }

  protected deleteModelAriaLabel(model: Model): string {
    const label = modelLabel(model);
    return $localize`:Aria label to delete model:Remove ${label}`;
  }

  // ── Credential actions ───────────────────────────────────────────────

  protected startCredentialEdit(): void {
    this.credentialControl.reset('');
    this.editingCredential.set(true);
  }

  protected cancelCredentialEdit(): void {
    this.credentialControl.reset('');
    this.editingCredential.set(false);
  }

  protected saveCredential(): void {
    if (this.credentialControl.invalid || this.savingCredential()) {
      this.credentialControl.markAsTouched();
      return;
    }

    const secret = this.credentialControl.value.trim();
    if (!secret) {
      this.credentialControl.markAsTouched();
      return;
    }

    this.savingCredential.set(true);

    this.providers.setCredential(this.providerId(), secret).subscribe({
      next: (saved) => {
        this.credentialControl.reset('');
        this.savingCredential.set(false);
        this.credential.set(saved);
        this.editingCredential.set(false);
        this.notify.success($localize`:Credential saved notification:Credential saved.`);
      },
      error: (error: unknown) => {
        this.credentialControl.reset('');
        this.savingCredential.set(false);
        this.notify.error(
          error,
          $localize`:Error saving credential:Could not save the credential.`,
        );
      },
    });
  }

  protected async removeCredential(): Promise<void> {
    const current = this.provider();
    if (!current || this.savingCredential()) {
      return;
    }

    const confirmed = await confirm(this.dialog, {
      title: $localize`:Remove credential dialog title:Remove credential?`,
      message: $localize`:Remove credential dialog message:The stored API key for “${current.name}” will be permanently deleted and cannot be recovered.`,
      confirmLabel: $localize`:Remove credential dialog confirm button:Remove`,
    });

    if (!confirmed) {
      return;
    }

    this.savingCredential.set(true);

    try {
      await firstValueFrom(this.providers.removeCredential(current.id));
      this.credential.set(null);
      this.editingCredential.set(false);
      this.credentialControl.reset('');
      this.notify.success($localize`:Credential removed notification:Credential removed.`);
    } catch (error) {
      this.notify.error(
        error,
        $localize`:Error removing credential:Could not remove the credential.`,
      );
    } finally {
      this.savingCredential.set(false);
    }
  }

  // ── Model actions ────────────────────────────────────────────────────

  protected discoverModels(): void {
    if (this.discovering()) {
      return;
    }

    this.discovering.set(true);
    this.discoveryError.set(null);

    this.providers.discoverModels(this.providerId()).subscribe({
      next: (summary) => {
        this.discovering.set(false);
        this.discoverySummary.set(summary);
        this.models.set(summary.models);
        this.catalog.refresh();
        this.notify.success($localize`:Model discovery succeeded notification:Models refreshed.`);
      },
      error: (error: unknown) => {
        this.discovering.set(false);
        const apiError = toApiError(error);
        const message =
          describeApiError(apiError) ||
          $localize`:Model discovery failed fallback:Could not discover models from this provider.`;
        this.discoveryError.set(message);
        this.notify.error(error, message);
      },
    });
  }

  protected openRegisterModel(): void {
    const current = this.provider();
    if (!current) {
      return;
    }

    const ref = this.dialog.open<ModelRegisterDialog, ModelRegisterDialogData, Model>(
      ModelRegisterDialog,
      {
        data: { providerId: current.id, providerName: current.name },
      },
    );

    ref.afterClosed().subscribe((created) => {
      if (created) {
        this.reloadModels();
        this.catalog.refresh();
      }
    });
  }

  protected async toggleModelEnabled(model: Model, enabled: boolean): Promise<void> {
    if (this.modelBusyId()) {
      return;
    }

    this.modelBusyId.set(model.id);

    try {
      const updated = await firstValueFrom(this.modelsApi.update(model.id, { enabled }));
      this.models.update((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      this.catalog.refresh();
    } catch (error) {
      this.notify.error(error, $localize`:Error updating model:Could not update the model.`);
      this.reloadModels();
    } finally {
      this.modelBusyId.set(null);
    }
  }

  protected async removeModel(model: Model): Promise<void> {
    if (this.modelBusyId()) {
      return;
    }

    const label = modelLabel(model);
    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete model dialog title:Remove model?`,
      message: $localize`:Delete model dialog message:“${label}” will be removed. Any agent currently assigned to it will have its model cleared.`,
      confirmLabel: $localize`:Delete model dialog confirm button:Remove`,
    });

    if (!confirmed) {
      return;
    }

    this.modelBusyId.set(model.id);

    try {
      await firstValueFrom(this.modelsApi.remove(model.id));
      this.notify.success($localize`:Model removed notification:Model removed.`);
      this.models.update((items) => items.filter((item) => item.id !== model.id));
      this.catalog.refresh();
    } catch (error) {
      this.notify.error(error, $localize`:Error removing model:Could not remove the model.`);
    } finally {
      this.modelBusyId.set(null);
    }
  }

  private reloadModels(): void {
    this.providers.listModels(this.providerId(), { limit: 100 }).subscribe({
      next: (page) => this.models.set(page.items),
      error: () => undefined,
    });
  }

  // ── Provider settings actions ────────────────────────────────────────

  protected reset(): void {
    const current = this.provider();
    if (!current) {
      return;
    }

    this.selectedKind.set(current.kind);
    this.applyKindRules(current.kind);
    this.form.reset(
      {
        name: current.name,
        kind: current.kind,
        baseUrl: current.baseUrl ?? '',
        isLocal: current.isLocal,
        enabled: current.enabled,
      },
      { emitEvent: false },
    );
    this.applyKindRules(current.kind);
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

  protected save(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const patch = this.buildPatch();

    if (Object.keys(patch).length === 0) {
      this.notify.success($localize`:Provider save unchanged notification:Nothing to save.`);
      return;
    }

    this.saving.set(true);

    this.providers.update(this.providerId(), patch).subscribe({
      next: (updated) => {
        this.saving.set(false);
        this.provider.set(updated);
        this.form.markAsPristine();
        this.reset();
        this.catalog.refresh();
        this.notify.success($localize`:Provider saved notification:Provider saved.`);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(error, $localize`:Error saving provider:Could not save the provider.`);
      },
    });
  }

  /**
   * Builds the PATCH body with only changed fields.
   *
   * Clearing `baseUrl` on a hosted provider sends `null` rather than `''` so
   * the API resets it to the provider's default endpoint.
   */
  private buildPatch(): UpdateProviderInput {
    const value = this.form.getRawValue();
    const current = this.provider();
    const patch: UpdateProviderInput = {};

    if (!current) {
      return patch;
    }

    const name = value.name.trim();
    if (name !== current.name) {
      patch.name = name;
    }

    if (value.kind !== current.kind) {
      patch.kind = value.kind;
    }

    const baseUrl = value.baseUrl.trim() || null;
    if (baseUrl !== current.baseUrl) {
      patch.baseUrl = baseUrl;
    }

    if (!isAlwaysLocal(value.kind) && value.isLocal !== current.isLocal) {
      patch.isLocal = value.isLocal;
    }

    if (value.enabled !== current.enabled) {
      patch.enabled = value.enabled;
    }

    return patch;
  }

  protected async removeProvider(): Promise<void> {
    const current = this.provider();
    if (!current) {
      return;
    }

    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete provider dialog title:Delete provider?`,
      message: $localize`:Delete provider dialog message:“${current.name}” will be deleted along with all of its registered models and its stored credential. Any agent using one of those models will have its model cleared.`,
      confirmLabel: $localize`:Delete provider dialog confirm button:Delete`,
    });

    if (!confirmed) {
      return;
    }

    try {
      await firstValueFrom(this.providers.remove(current.id));
      this.notify.success($localize`:Provider deleted notification:Provider deleted.`);
      this.catalog.refresh();
      void this.router.navigate(['/providers']);
    } catch (error) {
      this.notify.error(error, $localize`:Error deleting provider:Could not delete the provider.`);
    }
  }
}
