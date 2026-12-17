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

/** A first charge paid by a customer the product has not named since. */
export interface UnseenPayment {
  projectId: string
  gateway: string
  /** The gateway's charge id, to look it up there. */
  id: string
  amount: number
  currency: string
  at: Date
}

/** Products that name their customers, and their first payments not seen in them since. */
export interface UnseenPayments {
  /** Products whose events or AI calls named a customer (`$customer`) in the window. */
  watched: string[]
  items: UnseenPayment[]
}

/** How long after a payment the product has to show the customer before it counts. */
export const UNSEEN_GRACE_MS = 24 * 3_600_000

/**
 * Reconciliation between the gateway and the product: customers who paid for
 * the first time and that the product has not named since (no event, cost or
 * AI call with their `$customer` after the charge), as a customer who paid
 * and cannot get in. Only for products that name customers with the gateway's
 * customer id (the same id the "customers" rule uses), only first charges
 * (a renewal of someone who stopped using it is not this), and only once a
 * day went by since the charge. The gateway's id is matched by its hash, as
 * Money keeps it.
 */
export async function unseenPayments(
  client: ClickHouseClient,
  scope: MoneyScope,
  now = new Date(),
  limit = 50,
): Promise<UnseenPayments> {
  if (scope.projectIds.length === 0) return { watched: [], items: [] }
  const until = new Date(Math.min(scope.to.getTime(), now.getTime() - UNSEEN_GRACE_MS))
  const query_params = params(scope, {
    until: toClickHouseTime(until),
    limit,
  })
  const named = `
    SELECT project_id, customer, max(timestamp) AS last_seen FROM (
      SELECT project_id, JSONExtractString(properties, '$customer') AS customer, timestamp
      FROM events
      WHERE ${IN_SCOPE} AND timestamp >= {from:DateTime64(3, 'UTC')} AND position(properties, '"$customer"') > 0 AND JSONHas(properties, '$customer')
      UNION ALL
      SELECT project_id, customer, timestamp FROM ai_calls
      WHERE ${IN_SCOPE} AND timestamp >= {from:DateTime64(3, 'UTC')} AND customer != ''
      UNION ALL
      SELECT project_id, customer, timestamp FROM usage_costs
      WHERE ${IN_SCOPE} AND timestamp >= {from:DateTime64(3, 'UTC')} AND customer != ''
    )
    WHERE customer != ''
    GROUP BY project_id, customer`
  // Which products name customers, and the candidates of every product, read
  // side by side; the candidates are kept per product so the ones of watched
  // products are all there once the others are dropped.
  const watchedRead = client
    .query({
      query: `SELECT DISTINCT toString(project_id) AS project FROM (${named})`,
      query_params,
      format: 'JSONEachRow',
    })
    .then((r) => r.json<{ project: string }>())
  const candidates = client.query({
    query: `
      WITH
        firsts AS (
          SELECT connection_id, customer, min(at) AS first_at
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND customer != '' AND status IN ('paid', 'refunded')
          GROUP BY connection_id, customer
        ),
        seen AS (
          SELECT c.project_id AS project_id, c.connection_id AS connection_id,
            substring(lower(hex(SHA256(concat(toString(c.connection_id), ':', n.customer)))), 1, 32) AS customer,
            n.last_seen AS last_seen
          FROM (
            SELECT DISTINCT project_id, connection_id FROM payments WHERE ${IN_SCOPE}
          ) AS c
          INNER JOIN (${named}) AS n ON n.project_id = c.project_id
        )
      SELECT toString(p.project_id) AS project, p.gateway AS gateway, p.id AS id,
        p.amount AS amount, p.currency AS currency, p.at AS at
      FROM (
        SELECT project_id, connection_id, gateway, id, customer, amount, currency, at
        FROM payments FINAL
        WHERE ${IN_SCOPE} AND status = 'paid' AND customer != ''
          AND at >= {from:DateTime64(3, 'UTC')} AND at < {until:DateTime64(3, 'UTC')}
      ) AS p
      INNER JOIN firsts AS f ON f.connection_id = p.connection_id AND f.customer = p.customer
      LEFT JOIN seen AS s
        ON s.project_id = p.project_id AND s.connection_id = p.connection_id AND s.customer = p.customer
      WHERE f.first_at = p.at AND (s.last_seen IS NULL OR s.last_seen <= p.at)
      ORDER BY p.at DESC
      LIMIT {limit:UInt32} BY project`,
    query_params,
    clickhouse_settings: { ...ISO_TIMES, join_use_nulls: 1 },
    format: 'JSONEachRow',
  })
  const [watchedRows, result] = await Promise.all([watchedRead, candidates])
  const rows = await result.json<{
    project: string
    gateway: string
    id: string
    amount: string
    currency: string
    at: string
  }>()
  const watched = watchedRows.map((r) => r.project)
  const keep = new Set(watched)
  return {
    watched,
    items: rows
      .filter((r) => keep.has(r.project))
      .slice(0, limit)
      .map((r) => ({
        projectId: r.project,
        gateway: r.gateway,
        id: r.id,
        amount: Number(r.amount),
        currency: r.currency,
        at: iso(r.at),
      })),
  }
}
