/**
 * What `usage_events` records. Only the first two are model calls; the others
 * mark something being created and never carry tokens or a cost.
 */
export type UsageEventType =
  'chat_completion' | 'chat_compaction' | 'agent_created' | 'artifact_created';

/**
 * Totals over the usage log, `usage_events`.
 *
 * A cost or token count an event did not record is stored as NULL: such events
 * are left out of the sums and counted in the matching `unknown…EventCount`
 * instead.
 */
export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  /** US dollars, summed over the events that carry a cost. */
  readonly costUsd: number;
  readonly eventCount: number;
  readonly unknownTokensEventCount: number;
  readonly unknownCostEventCount: number;
}

/** `GET /api/v1/analytics/usage`, without grouping. */
export interface UsageResponse {
  readonly timeRange: { readonly from: string; readonly to: string };
  readonly timeZone: string;
  readonly totals: UsageTotals;
}

/** Query for `GET /api/v1/analytics/usage`. Both ends are ISO-8601 and inclusive. */
export interface UsageQuery {
  /** Defaults to 30 days before `to`. */
  readonly from?: string;
  /** Defaults to now. */
  readonly to?: string;
  /** One event type; all of them when omitted. */
  readonly eventType?: UsageEventType;
}
