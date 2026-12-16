import { Component, LOCALE_ID, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';

import { toApiError, type ApiError } from '../../core/api/api-error';
import {
  BUDGET_PERIODS,
  BUDGET_PERIOD_LABEL,
  MAX_LIMIT_USD,
  type UpdateBudgetInput,
} from '../../core/api/budget.models';
import { forkJoin } from 'rxjs';

import type { UsageEventType } from '../../core/api/analytics.models';
import { AnalyticsService } from '../../core/api/analytics.service';
import { BudgetService } from '../../core/api/budget.service';
import { appLocale } from '../../core/i18n/locale-number.pipe';
import { NotificationService } from '../../core/notifications/notification.service';
import { SpendService } from '../../core/workspace/spend.service';
import { UserProfileService } from '../../core/workspace/user-profile.service';

/**
 * The usage events that are model calls, and so the ones a cost belongs to.
 * The log also records agents and artifacts being created, never with a cost.
 */
const MODEL_CALL_EVENTS: readonly UsageEventType[] = ['chat_completion', 'chat_compaction'];
import { Panel } from '../../shared/ui/panel';
import { Skeleton } from '../../shared/ui/skeleton';

/**
 * Spending: the budget, and what has gone against it this period.
 *
 * The screen is honest about what the usage log can say. Costs are read from
 * `usage_events`, which every completion and compaction writes, but a call can
 * be recorded without a cost, and only calls with one count. So a zero means
 * either that nothing ran or that calls ran unpriced, and the notice reads the
 * period's usage totals to say which. Saying so is better than a meter the user
 * slowly works out is decorative.
 */
@Component({
  selector: 'app-budget',
  imports: [
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatTooltipModule,
    Panel,
    ReactiveFormsModule,
    Skeleton,
  ],
  templateUrl: './budget.html',
  styleUrl: './budget.scss',
})
export class Budget {
  private readonly api = inject(BudgetService);
  private readonly analytics = inject(AnalyticsService);
  private readonly notify = inject(NotificationService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly profile = inject(UserProfileService);
  private readonly buildLocale = inject(LOCALE_ID);

  protected readonly spend = inject(SpendService);
  protected readonly budget = this.spend.budget;

  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly error = signal<ApiError | null>(null);

  /**
   * Usage totals for the current period, read only while nothing with a cost
   * has been recorded: they tell "nothing ran" apart from "calls ran with no
   * cost". Null until read, and after a failed read, in which case the notice
   * says only what is true either way.
   */
  protected readonly periodUsage = signal<{ calls: number; unpriced: number } | null>(null);
  protected readonly unpricedCalls = computed(() => this.periodUsage()?.unpriced ?? 0);
  protected readonly nothingRan = computed(() => this.periodUsage()?.calls === 0);

  protected readonly periods = BUDGET_PERIODS;
  protected readonly periodLabel = BUDGET_PERIOD_LABEL;
  protected readonly maxLimit = MAX_LIMIT_USD;

  protected readonly form = this.formBuilder.nonNullable.group({
    limitUsd: this.formBuilder.control<number | null>(null, [
      Validators.min(0.01),
      Validators.max(MAX_LIMIT_USD),
    ]),
    period: this.formBuilder.nonNullable.control<(typeof BUDGET_PERIODS)[number]>('monthly'),
  });

  /** The period, written out for the current setting. */
  protected readonly periodPhrase = computed(() => {
    const period = this.budget()?.period;
    return period ? BUDGET_PERIOD_LABEL[period] : $localize`:Budget period phrase:this period`;
  });

  /** When the current period rolls over, in the user's own words. */
  protected readonly renewsAt = computed(() => {
    const end = this.budget()?.periodEnd;
    if (!end) {
      return null;
    }

    try {
      return new Intl.DateTimeFormat(appLocale(this.buildLocale, this.profile.profile()?.locale), {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: this.profile.profile()?.timezone ?? undefined,
      }).format(new Date(end));
    } catch {
      return new Date(end).toISOString();
    }
  });

  protected readonly renewsSubtitle = computed(() => {
    const at = this.renewsAt();
    return at
      ? $localize`:Budget renews subtitle:Renews ${at}`
      : $localize`:Budget renews subtitle:Renews —`;
  });

  protected barAriaLabel(spent: string, limit: string): string {
    return $localize`:Aria label for budget usage bar:${spent} of ${limit} used`;
  }

  protected periodOptionLabel(period: (typeof BUDGET_PERIODS)[number]): string {
    switch (period) {
      case 'daily':
        return $localize`:Budget period option:Daily`;
      case 'weekly':
        return $localize`:Budget period option:Weekly`;
      case 'monthly':
        return $localize`:Budget period option:Monthly`;
    }
  }

  constructor() {
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.error.set(null);

    this.api.get().subscribe({
      next: (budget) => {
        this.spend.set(budget);
        this.reset();
        this.loading.set(false);
        this.loadPeriodUsage(budget);
      },
      error: (error: unknown) => {
        this.error.set(toApiError(error));
        this.loading.set(false);
      },
    });
  }

  /** Reads the period's usage totals when the budget alone cannot say why it reads zero. */
  private loadPeriodUsage(budget: { callCount: number; periodStart: string }): void {
    this.periodUsage.set(null);

    if (budget.callCount > 0) {
      return;
    }

    // The usage endpoint filters on one event type at a time.
    forkJoin(
      MODEL_CALL_EVENTS.map((eventType) =>
        this.analytics.usage({ from: budget.periodStart, eventType }),
      ),
    ).subscribe({
      next: (responses) =>
        this.periodUsage.set({
          calls: responses.reduce((sum, usage) => sum + usage.totals.eventCount, 0),
          unpriced: responses.reduce((sum, usage) => sum + usage.totals.unknownCostEventCount, 0),
        }),
      error: () => this.periodUsage.set(null),
    });
  }

  /** Refills the form from the stored budget, discarding unsaved edits. */
  protected reset(): void {
    const budget = this.budget();
    if (!budget) {
      return;
    }

    this.form.reset({ limitUsd: budget.limitUsd, period: budget.period });
  }

  protected save(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const patch = this.buildPatch();

    if (Object.keys(patch).length === 0) {
      this.notify.success($localize`:Notification:Nothing to save.`);
      return;
    }

    this.saving.set(true);

    this.api.update(patch).subscribe({
      next: (budget) => {
        this.saving.set(false);
        this.spend.set(budget);
        this.form.markAsPristine();
        this.reset();
        this.loadPeriodUsage(budget);
        this.notify.success($localize`:Notification:Budget saved.`);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(error, $localize`:Notification:Could not save the budget.`);
      },
    });
  }

  /** Removes the budget, leaving spending reported but unbounded. */
  protected removeLimit(): void {
    this.saving.set(true);

    this.api.update({ limitUsd: null }).subscribe({
      next: (budget) => {
        this.saving.set(false);
        this.spend.set(budget);
        this.form.markAsPristine();
        this.reset();
        this.notify.success($localize`:Notification:Budget removed. Spending is still reported.`);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.notify.error(error, $localize`:Notification:Could not remove the budget.`);
      },
    });
  }

  /**
   * Builds the PATCH body.
   *
   * A field left as it was is omitted, so the API's "empty body is a no-op"
   * rule keeps `updatedAt` honest. An emptied limit field is sent as `null`,
   * which is what removes the budget.
   */
  private buildPatch(): UpdateBudgetInput {
    const value = this.form.getRawValue();
    const budget = this.budget();
    const patch: UpdateBudgetInput = {};

    if (!budget) {
      return patch;
    }

    // An empty number input reads as null, and so does a cleared one: both
    // mean "no budget", which is exactly what null stores.
    const limitUsd = value.limitUsd === null ? null : Number(value.limitUsd);

    if (limitUsd !== budget.limitUsd) {
      patch.limitUsd = limitUsd;
    }

    if (value.period !== budget.period) {
      patch.period = value.period;
    }

    return patch;
  }
}
