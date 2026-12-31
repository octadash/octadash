import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import { FAILED_BEFORE_END_DAYS, type MoneyScope, PRICED, priceAt } from './money'

/**
 * Where the money comes from and why it leaves: revenue and MRR by plan,
 * country and channel, and the reasons subscriptions ended. Read from the same
 * `payments` and `subscriptions` the rest of Money reads; amounts stay in each
 * currency's minor unit and the panel converts them.
 *
 * - Plan: the gateway's plan or product (Asaas: the subscription's
 *   description); a payment without one takes its subscription's.
 * - Country: the payment's, else the last one known for the same customer.
 * - Channel: where it was sold: the store for RevenueCat and App Store Connect
 *   (app_store, play_store...), else the gateway (stripe, asaas, abacatepay...).
 */

export type BreakdownDimension = 'plan' | 'country' | 'channel'

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

/** The last country known for each customer of the organization. */
const CUSTOMER_COUNTRY = `
  SELECT connection_id, customer, argMax(country, at) AS last_country
  FROM payments FINAL
  WHERE org_id = {org:UUID} AND customer != '' AND country != ''
  GROUP BY connection_id, customer`

/** Payments paid in the period with their plan, country and channel. */
const PAID = `
  SELECT
    p.connection_id AS connection_id,
    p.customer AS customer,
    p.currency AS currency,
    toString(toDate(p.at, {tz:String})) AS day,
    p.amount AS paid,
    p.refunded AS refunded,
    if(p.plan != '', p.plan, s.plan) AS plan,
    if(p.country != '', p.country, c.last_country) AS country,
    if(p.gateway IN ('revenuecat', 'app-store-connect') AND p.method != '', p.method, p.gateway) AS channel
  FROM (
    SELECT * FROM payments FINAL
    WHERE ${IN_SCOPE} AND status IN ('paid', 'refunded')
      AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
  ) AS p
  LEFT JOIN (
    SELECT connection_id, id, plan FROM subscriptions FINAL
    WHERE org_id = {org:UUID} AND plan != ''
  ) AS s ON p.connection_id = s.connection_id AND p.subscription_id = s.id
  LEFT JOIN (${CUSTOMER_COUNTRY}) AS c ON p.connection_id = c.connection_id AND p.customer = c.customer`

/** Paid and given back for one value of a dimension, on one day, in one currency. */
export interface BreakdownDay {
  /** The plan id, country code or channel; '' when not known. */
  key: string
  /** The account a plan belongs to; '' for country and channel. */
  connectionId: string
  /** "2026-11-28" in the organization's time zone. */
  day: string
  currency: string
  /** Charged and paid, in minor units (what was refunded later included). */
  paid: number
  refunded: number
}

export interface BreakdownCustomers {
  key: string
  connectionId: string
  /** Customers who paid in the period. */
  customers: number
}

export type RevenueBreakdown = { days: BreakdownDay[]; customers: BreakdownCustomers[] }

/**
 * Revenue in the period for each plan, country and channel, per day and
 * currency (so the panel converts each day at its rate), and how many
 * customers paid under each. One read of the period's payments feeds the three
 * dimensions: each payment counts once in each.
 */
export async function revenueBreakdowns(
  client: ClickHouseClient,
  scope: MoneyScope,
  timeZone: string,
): Promise<Record<BreakdownDimension, RevenueBreakdown>> {
  const out: Record<BreakdownDimension, RevenueBreakdown> = {
    plan: { days: [], customers: [] },
    country: { days: [], customers: [] },
    channel: { days: [], customers: [] },
  }
  if (scope.projectIds.length === 0) return out
  const result = await client.query({
    query: `
      SELECT
        d.1 AS dimension,
        d.2 AS key,
        -- A plan id is only unique within its account.
        if(dimension = 'plan', toString(connection_id), '') AS connection,
        day,
        currency,
        sum(paid) AS paid,
        sum(refunded) AS refunded,
        uniqExactIf(customer, customer != '') AS customers
      FROM (${PAID})
      ARRAY JOIN [('plan', plan), ('country', country), ('channel', channel)] AS d
      GROUP BY GROUPING SETS (
        (dimension, key, connection, day, currency),
        (dimension, key, connection)
      )`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: timeZone,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    dimension: BreakdownDimension
    key: string
    connection: string
    day: string
    currency: string
    paid: string
    refunded: string
    customers: string
  }>()
  for (const r of rows) {
    const into = out[r.dimension]
    if (!into) continue
    // The second grouping set leaves day and currency empty: the customers row.
    if (r.day === '')
      into.customers.push({
        key: r.key,
        connectionId: r.connection,
        customers: Number(r.customers),
      })
    else
      into.days.push({
        key: r.key,
        connectionId: r.connection,
        day: r.day,
        currency: r.currency,
        paid: Number(r.paid),
        refunded: Number(r.refunded),
      })
  }
  return out
}

/** Revenue for one dimension: see `revenueBreakdowns`, which reads all three at once. */
export async function revenueBreakdown(
  client: ClickHouseClient,
  scope: MoneyScope,
  timeZone: string,
  dimension: BreakdownDimension,
): Promise<RevenueBreakdown> {
  return (await revenueBreakdowns(client, scope, timeZone))[dimension]
}

/** MRR at a moment for one plan, country and channel, in one currency. */
export interface MrrSlice {
  connectionId: string
  plan: string
  country: string
  channel: string
  currency: string
  /** Minor units per month. */
  mrr: number
  /** Subscriptions paying. */
  count: number
}

/**
 * MRR at `at` split by plan, country and channel at once (trials left out,
 * each subscription at the price it had then, as Money's MRR): the panel sums
 * the slices for each dimension.
 */
export async function mrrBreakdown(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  at: Date,
): Promise<MrrSlice[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        toString(m.connection_id) AS connection,
        m.plan AS plan,
        c.last_country AS country,
        if(m.store != '', m.store, m.gateway) AS channel,
        m.currency AS currency,
        sum(m.price) AS mrr,
        count() AS count
      FROM (
        SELECT connection_id, who, plan, store, gateway, currency,
          ${priceAt("{at:DateTime64(3, 'UTC')}")} AS price
        FROM (${PRICED})
      ) AS m
      LEFT JOIN (${CUSTOMER_COUNTRY}) AS c ON m.connection_id = c.connection_id AND m.who = c.customer
      WHERE m.price > 0
      GROUP BY connection, plan, country, channel, currency`,
    query_params: { org: orgId, projects: projectIds, at: toClickHouseTime(at) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    connection: string
    plan: string
    country: string
    channel: string
    currency: string
    mrr: string
    count: string
  }>()
  return rows.map((r) => ({
    connectionId: r.connection,
    plan: r.plan,
    country: r.country,
    channel: r.channel,
    currency: r.currency,
    mrr: Number(r.mrr),
    count: Number(r.count),
  }))
}

/**
 * Why a subscription ended: the reason the gateway gave (Stripe's feedback,
 * RevenueCat's expiration reason), `payment_failed` when a payment failed
 * (said by the gateway or inferred as in Money's churn), `voluntary` when the
 * customer ended it without saying why, '' when nothing says.
 */
export interface CancellationReason {
  reason: string
  currency: string
  /** Subscriptions that ended in the period, trials that never paid left out. */
  count: number
  /** The price per month they had, in minor units. */
  mrr: number
}

export async function cancellationReasons(
  client: ClickHouseClient,
  scope: MoneyScope,
): Promise<CancellationReason[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT reason, currency, count() AS count, sum(mrr) AS mrr
      FROM (
        SELECT
          s.currency AS currency,
          s.mrr AS mrr,
          multiIf(
            s.cancel_reason != '', s.cancel_reason,
            s.end_reason = 'involuntary', 'payment_failed',
            s.end_reason = '' AND pay.failed_at > s.canceled_at - INTERVAL ${FAILED_BEFORE_END_DAYS} DAY
              AND pay.failed_at <= s.canceled_at + INTERVAL 1 DAY
              AND pay.paid_at < pay.failed_at, 'payment_failed',
            s.end_reason = 'voluntary', 'voluntary',
            '') AS reason
        FROM (
          SELECT * FROM subscriptions FINAL
          WHERE ${IN_SCOPE} AND status = 'canceled' AND canceled_at IS NOT NULL
            AND canceled_at >= {from:DateTime64(3, 'UTC')} AND canceled_at < {to:DateTime64(3, 'UTC')}
            AND (trial_end IS NULL OR canceled_at > trial_end + INTERVAL 1 DAY)
        ) AS s
        LEFT JOIN (
          SELECT connection_id, subscription_id,
            maxIf(at, status = 'failed') AS failed_at,
            maxIf(at, status IN ('paid', 'refunded')) AS paid_at
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND subscription_id != ''
          GROUP BY connection_id, subscription_id
        ) AS pay ON s.connection_id = pay.connection_id AND s.id = pay.subscription_id
      )
      GROUP BY reason, currency
      ORDER BY count DESC`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ reason: string; currency: string; count: string; mrr: string }>()
  return rows.map((r) => ({
    reason: r.reason,
    currency: r.currency,
    count: Number(r.count),
    mrr: Number(r.mrr),
  }))
}
