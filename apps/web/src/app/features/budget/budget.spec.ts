import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../environments/environment';
import type { UsageTotals } from '../../core/api/analytics.models';
import type { Budget as BudgetModel } from '../../core/api/budget.models';
import { Budget } from './budget';

const BUDGET_URL = `${environment.apiBaseUrl}/budget`;
const USAGE_URL = `${environment.apiBaseUrl}/analytics/usage`;

const NO_USAGE: UsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  eventCount: 0,
  unknownTokensEventCount: 0,
  unknownCostEventCount: 0,
};

/** Calls that ran and wrote usage events, none of them with a cost. */
function unpriced(count: number): UsageTotals {
  return {
    ...NO_USAGE,
    inputTokens: 120 * count,
    outputTokens: 40 * count,
    totalTokens: 160 * count,
    eventCount: count,
    unknownCostEventCount: count,
  };
}

const BUDGET: BudgetModel = {
  id: 'b1',
  limitUsd: 20,
  period: 'monthly',
  periodStart: '2026-10-01T00:00:00.000Z',
  periodEnd: '2026-11-01T00:00:00.000Z',
  spentUsd: 4.12,
  remainingUsd: 15.88,
  usedFraction: 0.206,
  callCount: 37,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-08T14:22:10.904Z',
};

const UNSET: BudgetModel = {
  ...BUDGET,
  limitUsd: null,
  spentUsd: 0,
  remainingUsd: null,
  usedFraction: null,
  callCount: 0,
};

type PeriodUsage = Partial<Record<'chat_completion' | 'chat_compaction', UsageTotals>>;

function setup(budget: BudgetModel = BUDGET, usage: PeriodUsage | 'error' = {}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [Budget],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });

  const httpMock = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(Budget);
  fixture.detectChanges();

  httpMock.expectOne(BUDGET_URL).flush(budget);
  fixture.detectChanges();

  // The usage totals are read only while nothing with a cost is recorded, one
  // request per model-call event type.
  if (budget.callCount === 0) {
    const requests = httpMock.match((req) => req.url === USAGE_URL);
    expect(requests.map((r) => r.request.params.get('eventType') ?? '').sort()).toEqual([
      'chat_compaction',
      'chat_completion',
    ]);

    for (const request of requests) {
      expect(request.request.params.get('from')).toBe(budget.periodStart);

      // One failed read cancels the other.
      if (request.cancelled) {
        continue;
      }

      const eventType = request.request.params.get('eventType') as keyof PeriodUsage;

      if (usage === 'error') {
        request.flush(null, { status: 500, statusText: 'Server Error' });
      } else {
        request.flush({
          timeRange: { from: budget.periodStart, to: budget.periodEnd },
          timeZone: 'UTC',
          totals: usage[eventType] ?? NO_USAGE,
          groups: [],
        });
      }
    }

    fixture.detectChanges();
  }

  const component = fixture.componentInstance as unknown as {
    form: { patchValue: (value: Record<string, unknown>) => void };
    buildPatch: () => Record<string, unknown>;
  };

  return { fixture, component, httpMock };
}

function text(fixture: { nativeElement: unknown }): string {
  return (fixture.nativeElement as HTMLElement).textContent ?? '';
}

describe('Budget screen', () => {
  it('shows the figures for the current period', () => {
    const { fixture } = setup();

    expect(text(fixture)).toContain('15.88');
    expect(text(fixture)).toContain('4.12');
    expect(text(fixture)).toContain('37');
  });

  it('says no limit rather than showing a remainder of nothing', () => {
    const { fixture } = setup(UNSET);

    expect(text(fixture)).toContain('no limit');
  });

  it('states that nothing has been charged, rather than presenting a full budget as a measurement', () => {
    const { fixture } = setup({ ...BUDGET, spentUsd: 0, callCount: 0 });

    expect(text(fixture)).toContain('Nothing has been charged yet');
  });

  it('says nothing has run when the period holds no usage at all', () => {
    const { fixture } = setup({ ...BUDGET, spentUsd: 0, callCount: 0 }, {});

    expect(text(fixture)).toContain('Nothing has been charged yet');
    expect(text(fixture)).toContain('Nothing has run in this period yet');
    expect(text(fixture)).not.toContain('No cost recorded yet');
  });

  it('says calls ran without a cost, rather than that nothing ran', () => {
    const { fixture } = setup(
      { ...BUDGET, spentUsd: 0, callCount: 0 },
      { chat_completion: unpriced(2), chat_compaction: unpriced(1) },
    );

    expect(text(fixture)).toContain('No cost recorded yet');
    expect(text(fixture)).toMatch(/3 model calls ran\s+in this period/);
    expect(text(fixture)).not.toContain('Nothing has run in this period yet');
    expect(text(fixture)).not.toContain('Nothing has been charged yet');
  });

  it('counts a single unpriced call in the singular', () => {
    const { fixture } = setup(
      { ...BUDGET, spentUsd: 0, callCount: 0 },
      { chat_completion: unpriced(1) },
    );

    expect(text(fixture)).toMatch(/1 model call ran\s+in this period/);
  });

  it('claims neither when the usage totals cannot be read', () => {
    const { fixture } = setup({ ...BUDGET, spentUsd: 0, callCount: 0 }, 'error');

    expect(text(fixture)).toContain('Nothing has been charged yet');
    expect(text(fixture)).toContain('Nothing recorded in this period carries a cost yet');
    expect(text(fixture)).not.toContain('Nothing has run in this period yet');
    expect(text(fixture)).not.toContain('No cost recorded yet');
  });

  it('drops that notice once something has been recorded, without reading the usage totals', () => {
    const { fixture, httpMock } = setup();

    expect(text(fixture)).not.toContain('Nothing has been charged yet');
    expect(text(fixture)).not.toContain('No cost recorded yet');
    httpMock.expectNone((req) => req.url === USAGE_URL);
  });

  it('offers to remove a budget that is set, and not one that is not', () => {
    expect(text(setup().fixture)).toContain('Remove budget');
    expect(text(setup(UNSET).fixture)).not.toContain('Remove budget');
  });
});

describe('Budget patch building', () => {
  it('sends nothing when nothing changed', () => {
    const { component } = setup();

    expect(component.buildPatch()).toEqual({});
  });

  it('sends only the limit when only the limit changed', () => {
    const { component } = setup();
    component.form.patchValue({ limitUsd: 50 });

    expect(component.buildPatch()).toEqual({ limitUsd: 50 });
  });

  it('sends only the period when only the period changed', () => {
    const { component } = setup();
    component.form.patchValue({ period: 'daily' });

    expect(component.buildPatch()).toEqual({ period: 'daily' });
  });

  it('removes the budget when the field is emptied', () => {
    const { component } = setup();
    component.form.patchValue({ limitUsd: null });

    expect(component.buildPatch()).toEqual({ limitUsd: null });
  });

  it('sets a first budget from an empty field', () => {
    const { component } = setup(UNSET);
    component.form.patchValue({ limitUsd: 20 });

    expect(component.buildPatch()).toEqual({ limitUsd: 20 });
  });

  it('collects both fields into one body', () => {
    const { component } = setup();
    component.form.patchValue({ limitUsd: 5, period: 'weekly' });

    expect(component.buildPatch()).toEqual({ limitUsd: 5, period: 'weekly' });
  });
});
