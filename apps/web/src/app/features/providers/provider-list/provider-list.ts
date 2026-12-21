import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { Subject, catchError, firstValueFrom, forkJoin, map, of, switchMap } from 'rxjs';

import { PAGE_SIZE_OPTIONS } from '../../../core/api/pagination';
import {
  PROVIDER_KIND_OPTIONS,
  providerKindLabel,
  type Provider,
  type ProviderCredential,
  type ProviderKind,
} from '../../../core/api/providers.models';
import { ProvidersService } from '../../../core/api/providers.service';
import { NotificationService } from '../../../core/notifications/notification.service';
import { ModelCatalogService } from '../../../core/workspace/model-catalog.service';
import { confirm } from '../../../shared/confirm-dialog/confirm-dialog';
import { ListState } from '../../../shared/list-state/list-state';
import { RelativeTimePipe } from '../../../shared/relative-time/relative-time.pipe';
import { Panel } from '../../../shared/ui/panel';
import { Skeleton } from '../../../shared/ui/skeleton';
import { ProviderCreateDialog } from '../provider-create/provider-create-dialog';

interface ProviderListFilters {
  readonly kind?: ProviderKind;
  readonly enabled?: boolean;
}

type CredentialBadge =
  | { readonly state: 'loading' }
  | { readonly state: 'set'; readonly maskedPreview: string }
  | { readonly state: 'missing' }
  | { readonly state: 'unknown' };

type EnabledFilter = 'all' | 'enabled' | 'disabled';

/**
 * `/providers` — configured AI providers, their state, and whether each has a
 * stored credential.
 */
@Component({
  selector: 'app-provider-list',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatMenuModule,
    MatPaginatorModule,
    MatSelectModule,
    Panel,
    RelativeTimePipe,
    RouterLink,
    Skeleton,
  ],
  templateUrl: './provider-list.html',
  styleUrl: './provider-list.scss',
})
export class ProviderList {
  private readonly providers = inject(ProvidersService);
  private readonly catalog = inject(ModelCatalogService);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** Bound from `?new=1`, the same way the other create flows are reached. */
  readonly new = input<string>();

  protected readonly pageSizeOptions = PAGE_SIZE_OPTIONS;
  protected readonly kindOptions = PROVIDER_KIND_OPTIONS;

  protected readonly kindFilter = signal<ProviderKind | 'all'>('all');
  protected readonly enabledFilter = signal<EnabledFilter>('all');

  protected readonly hasActiveFilters = computed(
    () => this.kindFilter() !== 'all' || this.enabledFilter() !== 'all',
  );

  protected readonly list = new ListState<Provider, ProviderListFilters>({
    load: (query) => this.providers.list(query),
    extraParams: () => {
      const kind = this.kindFilter();
      const enabled = this.enabledFilter();
      return {
        ...(kind !== 'all' ? { kind } : {}),
        ...(enabled === 'enabled' ? { enabled: true } : {}),
        ...(enabled === 'disabled' ? { enabled: false } : {}),
      };
    },
    initialSort: 'name',
    initialOrder: 'asc',
  });

  /**
   * Credential status keyed by provider id, fetched per visible page because
   * `GET /providers` intentionally keeps credential metadata on its own route.
   */
  private readonly credentialLookup = new Subject<readonly Provider[]>();
  protected readonly credentials = signal<ReadonlyMap<string, CredentialBadge>>(new Map());

  constructor() {
    this.credentialLookup
      .pipe(
        switchMap((items) => {
          if (!items.length) {
            return of(new Map<string, CredentialBadge>());
          }

          this.credentials.set(
            new Map(items.map((provider) => [provider.id, { state: 'loading' as const }])),
          );

          const requests = items.map((provider) =>
            this.providers.getCredential(provider.id).pipe(
              map((cred): [string, CredentialBadge] => [
                provider.id,
                cred?.configured
                  ? { state: 'set', maskedPreview: cred.maskedPreview }
                  : { state: 'missing' },
              ]),
              catchError(() => of<[string, CredentialBadge]>([provider.id, { state: 'unknown' }])),
            ),
          );

          return forkJoin(requests).pipe(map((entries) => new Map(entries)));
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((mapResult) => this.credentials.set(mapResult));

    effect(() => {
      this.credentialLookup.next(this.list.items());
    });

    effect(() => {
      if (this.new()) {
        this.clearNewFlag();
        this.create();
      }
    });
  }

  private clearNewFlag(): void {
    void this.router.navigate([], {
      queryParams: { new: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected setKindFilter(value: ProviderKind | 'all'): void {
    this.kindFilter.set(value);
    this.list.resetPage();
  }

  protected setEnabledFilter(value: EnabledFilter): void {
    this.enabledFilter.set(value);
    this.list.resetPage();
  }

  protected clearFilters(): void {
    this.kindFilter.set('all');
    this.enabledFilter.set('all');
    this.list.resetPage();
  }

  protected kindLabel(kind: ProviderKind): string {
    return providerKindLabel(kind);
  }

  protected credentialFor(providerId: string): CredentialBadge {
    return this.credentials().get(providerId) ?? { state: 'loading' };
  }

  protected moreActionsAriaLabel(name: string): string {
    return $localize`:Aria label for more actions:More actions for ${name}`;
  }

  protected create(): void {
    const ref = this.dialog.open<ProviderCreateDialog, undefined, Provider>(ProviderCreateDialog);

    ref.afterClosed().subscribe((provider) => {
      if (provider) {
        void this.router.navigate(['/providers', provider.id]);
      }
    });
  }

  protected async remove(provider: Provider): Promise<void> {
    const confirmed = await confirm(this.dialog, {
      title: $localize`:Delete provider dialog title:Delete provider?`,
      message: $localize`:Delete provider dialog message:“${provider.name}” will be deleted along with all of its registered models and its stored credential. Any agent using one of those models will have its model cleared.`,
      confirmLabel: $localize`:Delete provider dialog confirm button:Delete`,
    });

    if (!confirmed) {
      return;
    }

    try {
      await firstValueFrom(this.providers.remove(provider.id));
      this.notify.success($localize`:Provider deleted notification:Provider deleted.`);
      this.catalog.refresh();
      this.list.reloadAfterRemoval();
    } catch (error) {
      this.notify.error(error, $localize`:Error deleting provider:Could not delete the provider.`);
    }
  }
}

export type { CredentialBadge, ProviderCredential };
