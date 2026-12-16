import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import type { MoneyScope } from './money'

/**
 * Money in depth: how each payment method costs in fees and how revenue
 * from each month's new customers holds up in the months after. Amounts are
 * in minor units of each row's currency; the panel converts them.
 */

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

/** Per payment method, day and currency: what was paid and what the gateway kept. */
export interface MethodDay {
  /** card, pix, boleto, paypal...; '' when the gateway did not say. */
  method: string
  /** "2026-11-28" in the organization's time zone, for the day's exchange rate. */
  day: string
  currency: string
  /** Charged and paid (including what was refunded later). */
  paid: number
  refunded: number
  /** Fees the gateway reported; charges without a fee are left out of it. */
  fee: number
  /** Charges paid. */
  count: number
  /** Of those, the ones whose fee the gateway reported. */
  withFee: number
  /** What the charges with a known fee paid, so the fee share leaves the rest out. */
  paidWithFee: number
}

export async function methodDays(
  client: ClickHouseClient,
  scope: MoneyScope,
  timeZone: string,
): Promise<MethodDay[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        method,
        toString(toDate(at, {tz:String})) AS day,
        currency,
        sum(amount) AS paid,
        sum(refunded) AS refunded,
        sum(ifNull(fee, 0)) AS fees,
        count() AS n,
        countIf(isNotNull(fee)) AS with_fee,
        sumIf(amount, isNotNull(fee)) AS paid_with_fee
      FROM payments FINAL
      WHERE ${IN_SCOPE} AND status IN ('paid', 'refunded')
        AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY method, day, currency`,
    query_params: {
      org: scope.orgId,
      projects: scope.projectIds,
      from: toClickHouseTime(scope.from),
      to: toClickHouseTime(scope.to),
      tz: timeZone,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    method: r.method ?? '',
    day: r.day ?? '',
    currency: r.currency ?? '',
    paid: Number(r.paid),
    refunded: Number(r.refunded),
    fee: Number(r.fees),
    count: Number(r.n),
    withFee: Number(r.with_fee),
    paidWithFee: Number(r.paid_with_fee),
  }))
}

/** One cell of the cohort table: customers who first paid in `cohort`, seen in `month`. */
export interface CohortCell {
  /** "2026-09", the month of the customer's first payment, in the organization's time zone. */
  cohort: string
  /** "2026-11", the month this cell covers. */
  month: string
  currency: string
  /** Customers of the cohort who paid something in the month. */
  customers: number
  /** Paid less refunded in the month, minor units. */
  amount: number
}

/**
 * Revenue of each month's new paying customers in that month and every month
 * after, for cohorts from `since` on. A customer is the gateway's customer of
 * one connection; payments without a customer (a guest checkout) have no
 * cohort and are left out. The first payment is the first ever, not the first
 * in the window, so an old customer never shows up as new.
 */
export async function revenueCohorts(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  since: Date,
  timeZone: string,
): Promise<CohortCell[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        cohort,
        formatDateTime(toStartOfMonth(at, {tz:String}), '%Y-%m') AS month,
        currency,
        uniqExactIf((connection_id, customer), net > 0) AS customers,
        sum(net) AS amount
      FROM (
        SELECT p.connection_id AS connection_id, p.customer AS customer, p.at AS at,
          p.currency AS currency, p.net AS net, f.cohort AS cohort
        FROM (
          SELECT connection_id, customer, at, currency,
            if(status IN ('paid', 'refunded'), amount, 0) - refunded AS net
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND customer != '' AND status IN ('paid', 'refunded')
            AND at >= {since:DateTime64(3, 'UTC')}
        ) AS p
        INNER JOIN (
          SELECT connection_id, customer,
            formatDateTime(toStartOfMonth(min(at), {tz:String}), '%Y-%m') AS cohort,
            min(at) AS first_at
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND customer != '' AND status IN ('paid', 'refunded')
          GROUP BY connection_id, customer
          HAVING first_at >= {since:DateTime64(3, 'UTC')}
        ) AS f ON p.connection_id = f.connection_id AND p.customer = f.customer
      )
      GROUP BY cohort, month, currency
      ORDER BY cohort, month`,
    query_params: {
      org: orgId,
      projects: projectIds,
      since: toClickHouseTime(since),
      tz: timeZone,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  return rows.map((r) => ({
    cohort: r.cohort ?? '',
    month: r.month ?? '',
    currency: r.currency ?? '',
    customers: Number(r.customers),
    amount: Number(r.amount),
  }))
}
