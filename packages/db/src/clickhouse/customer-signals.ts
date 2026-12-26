import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'

/**
 * What the diagnoses that cross Money with another area read: new customers
 * the product never named after paying, errors on the buying path while the
 * sales fell, and what each paying customer pays a month. The decisions live
 * in the worker.
 */

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

/** New customers of one product: in the last week, and in the 4 weeks before. */
export interface NewCustomerSightings {
  projectId: string
  /** Customers whose first charge was paid in the last 7 days (after the grace day). */
  recent: number
  /** Of them, the ones the product did not name after paying. */
  recentUnseen: number
  /** The same for the 4 weeks before. */
  before: number
  beforeUnseen: number
}

/** The window "recent" covers, before the grace day. */
export const SIGHTING_RECENT_DAYS = 7
/** The usual: the 4 weeks before the recent window. */
export const SIGHTING_BEFORE_DAYS = 28

/**
 * For each product that names its customers (`$customer` on events, AI calls
 * or costs, with the gateway's customer id), how many customers paid for the
 * first time and how many of them it has not named since, for the last 7 days
 * and the 4 weeks before. A charge counts once a day went by (`graceMs`), as
 * in "Paid and not seen" on Money. Products that name nobody are left out.
 */
export async function newCustomerSightings(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  now: Date,
  graceMs = 24 * 3_600_000,
): Promise<NewCustomerSightings[]> {
  if (projectIds.length === 0) return []
  const until = now.getTime() - graceMs
  const split = until - SIGHTING_RECENT_DAYS * 86_400_000
  const from = split - SIGHTING_BEFORE_DAYS * 86_400_000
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
  const result = await client.query({
    query: `
      WITH
        named AS (${named}),
        seen AS (
          SELECT c.project_id AS project_id, c.connection_id AS connection_id,
            substring(lower(hex(SHA256(concat(toString(c.connection_id), ':', n.customer)))), 1, 32) AS customer,
            n.last_seen AS last_seen
          FROM (SELECT DISTINCT project_id, connection_id FROM payments WHERE ${IN_SCOPE}) AS c
          INNER JOIN named AS n ON n.project_id = c.project_id
        ),
        firsts AS (
          SELECT connection_id, customer, argMin(project_id, at) AS pid,
            argMin(status, at) AS first_status, min(at) AS first_at
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND customer != '' AND status IN ('paid', 'refunded')
          GROUP BY connection_id, customer
          HAVING first_at >= {from:DateTime64(3, 'UTC')} AND first_at < {until:DateTime64(3, 'UTC')}
            AND first_status = 'paid'
        )
      SELECT toString(f.pid) AS project,
        countIf(f.first_at >= {split:DateTime64(3, 'UTC')}) AS recent,
        countIf(f.first_at >= {split:DateTime64(3, 'UTC')} AND (s.last_seen IS NULL OR s.last_seen <= f.first_at)) AS recent_unseen,
        countIf(f.first_at < {split:DateTime64(3, 'UTC')}) AS before,
        countIf(f.first_at < {split:DateTime64(3, 'UTC')} AND (s.last_seen IS NULL OR s.last_seen <= f.first_at)) AS before_unseen
      FROM firsts AS f
      LEFT JOIN seen AS s
        ON s.project_id = f.pid AND s.connection_id = f.connection_id AND s.customer = f.customer
      WHERE f.pid IN (SELECT DISTINCT project_id FROM named)
      GROUP BY f.pid`,
    query_params: {
      org: orgId,
      projects: projectIds,
      from: toClickHouseTime(new Date(from)),
      split: toClickHouseTime(new Date(split)),
      until: toClickHouseTime(new Date(until)),
    },
    clickhouse_settings: { ...ISO_TIMES, join_use_nulls: 1 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    recent: string
    recent_unseen: string
    before: string
    before_unseen: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    recent: Number(r.recent),
    recentUnseen: Number(r.recent_unseen),
    before: Number(r.before),
    beforeUnseen: Number(r.before_unseen),
  }))
}

/**
 * Pages of the buying path, by a word in the address: English and Portuguese,
 * as a whole path segment or the start of one (`/checkout`, `/billing/plan`,
 * `/assinar-agora`).
 */
export const BUYING_PATH =
  '(?i)(^|/)(checkout|pay|payment|payments|billing|subscribe|subscription|upgrade|pricing|plans?|cart|purchase|buy|order|pagamento|pagar|assinar|assinatura|planos?|carrinho|comprar|compra|pedido)([/_.?#-]|$)'

/** Errors on the buying path of one product in a window. */
export interface CheckoutErrors {
  orgId: string
  projectId: string
  /** People the errors hit (the app's user, else the day's visitor). */
  people: number
  events: number
  /** The pages with the most of them. */
  pages: string[]
}

/** Errors on pages of the buying path since `since`, per product, across every organization. */
export async function checkoutErrors(
  client: ClickHouseClient,
  since: Date,
  now: Date,
): Promise<CheckoutErrors[]> {
  const result = await client.query({
    query: `
      SELECT toString(org_id) AS org, toString(project_id) AS project,
        uniqExactIf(person, person != '') AS people, count() AS events, topK(3)(page) AS pages
      FROM (
        SELECT org_id, project_id, person, if(path != '', path, path(url)) AS page
        FROM errors
        WHERE timestamp >= {since:DateTime64(3, 'UTC')} AND timestamp <= {now:DateTime64(3, 'UTC')}
      )
      WHERE match(page, {pattern:String})
      GROUP BY org_id, project_id`,
    query_params: {
      since: toClickHouseTime(since),
      now: toClickHouseTime(now),
      pattern: BUYING_PATH,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    org: string
    project: string
    people: string
    events: string
    pages: string[]
  }>()
  return rows.map((r) => ({
    orgId: r.org,
    projectId: r.project,
    people: Number(r.people),
    events: Number(r.events),
    pages: r.pages,
  }))
}

/** Paid charges of one product in a window and on the same hours of the days before. */
export interface SalesPace {
  projectId: string
  recent: number
  /** Average of the same hours over the days before. */
  usual: number
}

/**
 * Paid charges of these products in the last `hours`, and their average in
 * the same hours of each of the `days` days before.
 */
export async function salesPace(
  client: ClickHouseClient,
  projectIds: string[],
  now: Date,
  hours: number,
  days = 28,
): Promise<SalesPace[]> {
  if (projectIds.length === 0) return []
  const windowMs = hours * 3_600_000
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project,
        countIf(at >= {since:DateTime64(3, 'UTC')}) AS recent,
        countIf(at < {since:DateTime64(3, 'UTC')}
          AND ({nowMs:Int64} - toUnixTimestamp64Milli(at)) % 86400000 < {windowMs:Int64}) AS before
      FROM payments FINAL
      WHERE project_id IN {projects:Array(UUID)} AND status IN ('paid', 'refunded')
        -- The App Store tells its sales a day later and with no hour: not a pace.
        AND gateway != 'app-store-connect'
        AND at >= {from:DateTime64(3, 'UTC')} AND at <= {now:DateTime64(3, 'UTC')}
      GROUP BY project_id`,
    query_params: {
      projects: projectIds,
      since: toClickHouseTime(new Date(now.getTime() - windowMs)),
      from: toClickHouseTime(new Date(now.getTime() - days * 86_400_000 - windowMs)),
      now: toClickHouseTime(now),
      nowMs: now.getTime(),
      windowMs,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; recent: string; before: string }>()
  return rows.map((r) => ({
    projectId: r.project,
    recent: Number(r.recent),
    usual: Number(r.before) / days,
  }))
}

/** What one customer pays a month in subscriptions now, in one currency. */
export interface CustomerMrr {
  projectId: string
  connectionId: string
  /** The gateway's customer id, hashed with the connection. */
  customer: string
  currency: string
  /** Minor units a month. */
  mrr: number
}

/** Each customer's active subscriptions at `now`, trials left out. */
export async function customerMrrNow(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  now: Date,
): Promise<CustomerMrr[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, toString(connection_id) AS connection, customer,
        currency, sum(mrr) AS monthly
      FROM subscriptions FINAL
      WHERE ${IN_SCOPE} AND customer != '' AND status != 'trialing' AND mrr > 0
        AND started_at <= {now:DateTime64(3, 'UTC')}
        AND (canceled_at IS NULL OR canceled_at > {now:DateTime64(3, 'UTC')})
      GROUP BY project_id, connection_id, customer, currency`,
    query_params: { org: orgId, projects: projectIds, now: toClickHouseTime(now) },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    connection: string
    customer: string
    currency: string
    monthly: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    connectionId: r.connection,
    customer: r.customer,
    currency: r.currency,
    mrr: Number(r.monthly),
  }))
}
