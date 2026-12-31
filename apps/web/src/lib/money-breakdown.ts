/**
 * Where the revenue comes from (by plan, country and channel) and why
 * subscriptions ended, put together from the rows `@octadash/db` reads.
 * Amounts arrive already converted to the organization's currency, minor
 * units; shares are 0 to 100.
 */

/** Rows shown in a breakdown before the rest are summed as "Others". */
export const SHOWN_ROWS = 10

export interface BreakdownRow {
  /** Plan id, country code or channel; '' when not known; '*' for "Others". */
  key: string
  /** The account a plan belongs to ('' for country and channel). */
  connectionId: string
  /** Paid less refunded in the period. */
  revenue: number
  /** Share of the period's revenue. */
  share: number | null
  customers: number
  /** MRR at the end of the period. */
  mrr: number
  subscriptions: number
}

/** Rows that are the same key of the same account. */
const id = (key: string, connectionId: string) => `${connectionId}\u0000${key}`

/**
 * One row per value: the revenue of the period, the customers who paid, and
 * the MRR now. Largest first (revenue, then MRR); past `shown` rows, the rest
 * add up to one "Others" row (key '*').
 */
export function breakdownRows(
  revenue: { key: string; connectionId: string; amount: number }[],
  customers: { key: string; connectionId: string; customers: number }[],
  mrr: { key: string; connectionId: string; mrr: number; count: number }[],
  shown = SHOWN_ROWS,
): BreakdownRow[] {
  const rows = new Map<string, BreakdownRow>()
  const row = (key: string, connectionId: string) => {
    const k = id(key, connectionId)
    let r = rows.get(k)
    if (!r) {
      r = { key, connectionId, revenue: 0, share: null, customers: 0, mrr: 0, subscriptions: 0 }
      rows.set(k, r)
    }
    return r
  }
  for (const r of revenue) row(r.key, r.connectionId).revenue += r.amount
  for (const c of customers) row(c.key, c.connectionId).customers += c.customers
  for (const m of mrr) {
    const r = row(m.key, m.connectionId)
    r.mrr += m.mrr
    r.subscriptions += m.count
  }
  const total = [...rows.values()].reduce((s, r) => s + r.revenue, 0)
  const sorted = [...rows.values()]
    .filter((r) => r.revenue !== 0 || r.mrr !== 0 || r.customers > 0)
    .map((r) => ({ ...r, share: total > 0 ? (r.revenue / total) * 100 : null }))
    .sort((a, b) => b.revenue - a.revenue || b.mrr - a.mrr || a.key.localeCompare(b.key))
  if (sorted.length <= shown + 1) return sorted
  const rest = sorted.slice(shown)
  const others: BreakdownRow = {
    key: '*',
    connectionId: '',
    revenue: rest.reduce((s, r) => s + r.revenue, 0),
    share: null,
    // A customer can pay under two of the rest: the sum may count them twice.
    customers: rest.reduce((n, r) => n + r.customers, 0),
    mrr: rest.reduce((s, r) => s + r.mrr, 0),
    subscriptions: rest.reduce((n, r) => n + r.subscriptions, 0),
  }
  others.share = total > 0 ? (others.revenue / total) * 100 : null
  return [...sorted.slice(0, shown), others]
}

/** Reasons the panel words itself; any other shows as the gateway wrote it. */
export const KNOWN_CANCEL_REASONS = [
  // Stripe's cancellation feedback.
  'too_expensive',
  'missing_features',
  'switched_service',
  'unused',
  'customer_service',
  'too_complex',
  'low_quality',
  'other',
  // RevenueCat's expiration reasons.
  'unsubscribe',
  'billing_error',
  'developer_initiated',
  'price_increase',
  'customer_support',
  'unknown',
  // Octadash's own.
  'payment_failed',
  'payment_disputed',
  'voluntary',
  '',
] as const

export interface CancellationRow {
  reason: string
  count: number
  /** MRR those subscriptions had. */
  mrr: number
  /** Share of the subscriptions that ended. */
  share: number
}

/**
 * Subscriptions that ended in the period, by reason, most first. RevenueCat's
 * billing_error is the same as a payment that failed, so they count together.
 */
export function cancellationRows(rows: { reason: string; count: number; mrr: number }[]): {
  total: number
  mrr: number
  rows: CancellationRow[]
} {
  const by = new Map<string, { count: number; mrr: number }>()
  for (const r of rows) {
    const reason = r.reason === 'billing_error' ? 'payment_failed' : r.reason
    const row = by.get(reason) ?? { count: 0, mrr: 0 }
    row.count += r.count
    row.mrr += r.mrr
    by.set(reason, row)
  }
  const total = [...by.values()].reduce((n, r) => n + r.count, 0)
  return {
    total,
    mrr: [...by.values()].reduce((s, r) => s + r.mrr, 0),
    rows: [...by.entries()]
      .map(([reason, r]) => ({ reason, ...r, share: total > 0 ? (r.count / total) * 100 : 0 }))
      // Not knowing why goes last, whatever its size.
      .sort(
        (a, b) =>
          Number(a.reason === '') - Number(b.reason === '') ||
          b.count - a.count ||
          a.reason.localeCompare(b.reason),
      ),
  }
}

/** Names of the channels that are not a gateway's own name. */
export const CHANNEL_NAMES: Record<string, string> = {
  stripe: 'Stripe',
  asaas: 'Asaas',
  abacatepay: 'AbacatePay',
  paddle: 'Paddle',
  revenuecat: 'RevenueCat',
  app_store: 'App Store',
  mac_app_store: 'Mac App Store',
  play_store: 'Google Play',
  amazon: 'Amazon Appstore',
  rc_billing: 'RevenueCat Web Billing',
  roku: 'Roku',
  test_store: 'Test Store',
}
