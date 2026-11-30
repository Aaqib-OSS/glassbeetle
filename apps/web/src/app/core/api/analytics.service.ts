import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import type { UsageQuery, UsageResponse } from './analytics.models';
import { ApiClient } from './api-base';
import { toHttpParams } from './http-params';

/** `/api/v1/analytics` — totals over the usage log. */
@Injectable({ providedIn: 'root' })
export class AnalyticsService extends ApiClient {
  /** Token, cost and event totals for a time range. */
  usage(query: UsageQuery = {}): Observable<UsageResponse> {
    return this.http.get<UsageResponse>(this.url('/analytics/usage'), {
      params: toHttpParams({ ...query }),
    });
  }
}
