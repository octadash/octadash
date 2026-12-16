import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import type { MoneyScope } from './money'

/**
 * What goes wrong with the money, read from the same `payments` and
 * `subscriptions` the rest of Money reads: charges still open or late,
 * charges refused and why, refunds and chargebacks, and trials that did or
 * did not turn into a paid subscription. Amounts stay in each currency's
 * minor unit; the panel converts them.
 */

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

const params = (scope: MoneyScope, extra: Record<string, unknown> = {}) => ({
  org: scope.orgId,
  projects: scope.projectIds,
  from: toClickHouseTime(scope.from),
  to: toClickHouseTime(scope.to),
  ...extra,
})

const iso = (value: string) => new Date(value.endsWith('Z') ? value : `${value}Z`)

/** A charge not paid yet (pending), past its due date (overdue) or refused (failed). */
export type ProblemStatus = 'pending' | 'overdue' | 'failed'

/** Charges with one status, reason and currency. */
export interface PaymentProblem {
  projectId: string
  status: ProblemStatus
  /** Why it failed, as the gateway says it ('' for pending and overdue). */
  failure: string
  currency: string
  count: number
  /** Sum of the charges, in minor units. */
  amount: number
  /** The oldest of them. */
  oldest: Date
}

/** How far back a charge still open counts: older ones are abandoned, not money to come. */
export const OPEN_CHARGES_DAYS = 365

/**
 * Charges open now (pending or overdue, whatever the period, up to a year
 * old) and charges refused in the period, by reason. A refused charge that
 * was paid on a later try is a different charge at most gateways, so both
 * show: one refused, one paid.
 */
export async function paymentProblems(
  client: ClickHouseClient,
  scope: MoneyScope,
  now = new Date(),
): Promise<PaymentProblem[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, status, failure, currency,
        count() AS n, sum(amount) AS amount, min(at) AS oldest
      FROM payments FINAL
      WHERE ${IN_SCOPE}
        AND (
          (status IN ('pending', 'overdue') AND at >= {openSince:DateTime64(3, 'UTC')})
          OR (status = 'failed' AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')})
        )
      GROUP BY project, status, failure, currency
      ORDER BY n DESC`,
    query_params: params(scope, {
      openSince: toClickHouseTime(new Date(now.getTime() - OPEN_CHARGES_DAYS * 86_400_000)),
    }),
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    status: ProblemStatus
    failure: string
    currency: string
    n: string
    amount: string
    oldest: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    status: r.status,
    failure: r.status === 'failed' ? r.failure : '',
    currency: r.currency,
    count: Number(r.n),
    amount: Number(r.amount),
    oldest: iso(r.oldest),
  }))
}

/** Refunds and chargebacks of the charges made in the period, per product and currency. */
export interface RefundsAndDisputes {
  projectId: string
  currency: string
  /** Charges paid in the period (refunded later or not), for the rates. */
  paidCount: number
  paidAmount: number
  /** Charges given back, in full or in part, without a chargeback. */
  refundCount: number
  refundAmount: number
  /** Chargebacks by state, with what the bank took back (open, lost) or charged (won). */
  disputes: Record<'open' | 'won' | 'lost', { count: number; amount: number }>
}

/**
 * Refunds and chargebacks, by when the charge was made (the gateways do not
 * all say when the money went back). A chargeback open or lost counts what
 * was taken back; one won, the charge, since its money came back.
 */
export async function refundsAndDisputes(
  client: ClickHouseClient,
  scope: MoneyScope,
): Promise<RefundsAndDisputes[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, currency,
        countIf(status IN ('paid', 'refunded')) AS paid_count,
        sumIf(amount, status IN ('paid', 'refunded')) AS paid_amount,
        countIf(refunded > 0 AND dispute IN ('', 'won')) AS refund_count,
        sumIf(refunded, dispute IN ('', 'won')) AS refund_amount,
        countIf(dispute = 'open') AS open_count,
        sumIf(refunded, dispute = 'open') AS open_amount,
        countIf(dispute = 'won') AS won_count,
        sumIf(amount, dispute = 'won') AS won_amount,
        countIf(dispute = 'lost') AS lost_count,
        sumIf(refunded, dispute = 'lost') AS lost_amount
      FROM payments FINAL
      WHERE ${IN_SCOPE} AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY project, currency
      HAVING paid_count > 0 OR open_count > 0 OR won_count > 0 OR lost_count > 0`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  const n = (r: Record<string, string>, key: string) => Number(r[key] ?? 0)
  return rows.map((r) => ({
    projectId: r.project ?? '',
    currency: r.currency ?? '',
    paidCount: n(r, 'paid_count'),
    paidAmount: n(r, 'paid_amount'),
    refundCount: n(r, 'refund_count'),
    refundAmount: n(r, 'refund_amount'),
    disputes: {
      open: { count: n(r, 'open_count'), amount: n(r, 'open_amount') },
      won: { count: n(r, 'won_count'), amount: n(r, 'won_amount') },
      lost: { count: n(r, 'lost_count'), amount: n(r, 'lost_amount') },
    },
  }))
}

/** Trials of one product. */
export interface TrialStats {
  projectId: string
  /** Trials that began in the period. */
  started: number
  /** Trials whose end fell in the period (up to now). */
  ended: number
  /** Of those, the ones with a paid charge on the subscription at or after the end. */
  converted: number
  /** Subscriptions in a trial now. */
  inTrial: number
}

/**
 * How many trials turned into a paid subscription: a trial converts when the
 * subscription has a paid charge from a day before its trial ended (stores
 * charge up to a day early) onwards. One canceled before the end, or whose
 * first charge failed and never went through, did not convert.
 */
export async function trialStats(
  client: ClickHouseClient,
  scope: MoneyScope,
  now = new Date(),
): Promise<TrialStats[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(s.project_id) AS project,
        countIf(s.started_at >= {from:DateTime64(3, 'UTC')} AND s.started_at < {to:DateTime64(3, 'UTC')}) AS started,
        countIf(s.trial_end >= {from:DateTime64(3, 'UTC')} AND s.trial_end < {until:DateTime64(3, 'UTC')}) AS ended,
        countIf(s.trial_end >= {from:DateTime64(3, 'UTC')} AND s.trial_end < {until:DateTime64(3, 'UTC')}
          AND p.last_paid IS NOT NULL AND p.last_paid >= s.trial_end - INTERVAL 1 DAY) AS converted,
        countIf(s.status = 'trialing' AND s.trial_end > {now:DateTime64(3, 'UTC')}) AS in_trial
      FROM (
        SELECT project_id, connection_id, id, status, started_at, trial_end
        FROM subscriptions FINAL
        WHERE ${IN_SCOPE} AND trial_end IS NOT NULL
      ) AS s
      LEFT JOIN (
        SELECT connection_id, subscription_id, max(at) AS last_paid
        FROM payments FINAL
        WHERE ${IN_SCOPE} AND subscription_id != '' AND amount > 0
          AND status IN ('paid', 'refunded')
        GROUP BY connection_id, subscription_id
      ) AS p ON p.connection_id = s.connection_id AND p.subscription_id = s.id
      GROUP BY project`,
    query_params: params(scope, {
      until: toClickHouseTime(new Date(Math.min(scope.to.getTime(), now.getTime()))),
      now: toClickHouseTime(now),
    }),
    clickhouse_settings: { join_use_nulls: 1 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    started: string
    ended: string
    converted: string
    in_trial: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    started: Number(r.started),
    ended: Number(r.ended),
    converted: Number(r.converted),
    inTrial: Number(r.in_trial),
  }))
}
