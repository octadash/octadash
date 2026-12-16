import type { ClickHouseClient } from '@clickhouse/client'
import type { UsageDayItem } from '../usage-prices'
import { aiCallsOnce } from './ai'
import { toClickHouseTime } from './events'
import { stamped } from './inserted'

/** One `$cost` event, as the worker writes it to `usage_costs`. */
export interface UsageCostRow {
  org_id: string
  project_id: string
  source_id: string
  /** UTC, "2026-11-28 12:00:00.000". */
  timestamp: string
  /** Who was paid, as the app named it: "Google Maps", "Twilio", "Tavily". */
  provider: string
  /** What was paid for: a SKU, an API, a plan item ("Dynamic Maps", "SMS"). */
  item: string
  quantity: number
  /** "request", "minute", "message"... empty when the app did not say. */
  unit: string
  /** Millionths of `currency`; 0 when the app sent no amount (`priced` 0). */
  amount_micros: number
  /** 1 when the app sent the amount, 0 when the unit price set in Costs prices it. */
  priced?: number
  /** ISO 4217, upper case. */
  currency: string
  /** The app's customer: an account, a company, the gateway's customer id. */
  customer: string
  /** The event's other properties, as text. */
  tags: Record<string, string>
  event_uuid: string
  retention_days?: number
}

export async function insertUsageCosts(
  client: ClickHouseClient,
  rows: UsageCostRow[],
  token?: string,
) {
  if (rows.length === 0) return
  await client.insert({
    table: 'usage_costs',
    values: stamped(rows),
    format: 'JSONEachRow',
    clickhouse_settings: token ? { insert_deduplication_token: `${token}:cost` } : {},
  })
}

export interface CostScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
}

const params = (scope: CostScope, extra: Record<string, unknown> = {}) => ({
  org: scope.orgId,
  projects: scope.projectIds,
  from: toClickHouseTime(scope.from),
  to: toClickHouseTime(scope.to),
  ...extra,
})

const WHERE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

/** What one product's reported usage cost on one day, in one currency. */
export interface UsageCostDay {
  projectId: string
  /** "2026-11-28", in the time zone asked for. */
  day: string
  provider: string
  currency: string
  /** In major units of `currency`, exact to the millionth. */
  amount: number
}

/** Reported usage cost per product, day, provider and currency, for Costs to count. */
export async function usageCostDays(
  client: ClickHouseClient,
  scope: CostScope,
  timeZone: string,
): Promise<UsageCostDay[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, toString(toDate(timestamp, {tz:String})) AS day,
        provider, currency, sum(amount_micros) AS micros
      FROM usage_costs
      WHERE ${WHERE}
      GROUP BY project_id, day, provider, currency
      HAVING micros != 0`,
    query_params: params(scope, { tz: timeZone }),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    day: string
    provider: string
    currency: string
    micros: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    day: r.day,
    provider: r.provider,
    currency: r.currency,
    amount: Number(r.micros) / 1e6,
  }))
}

/**
 * What the apps reported per product, day, provider, item and currency, for
 * the prices and free tiers of Costs: the units sent with an amount and that
 * amount, and the units sent without one. Days in `timeZone`.
 */
export async function usageDayItems(
  client: ClickHouseClient,
  scope: CostScope,
  timeZone: string,
): Promise<UsageDayItem[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, toString(toDate(timestamp, {tz:String})) AS day,
        provider, item, currency,
        sumIf(quantity, priced = 1) AS units, sumIf(amount_micros, priced = 1) AS micros,
        sumIf(quantity, priced = 0) AS unpriced
      FROM usage_costs
      WHERE ${WHERE}
      GROUP BY project_id, day, provider, item, currency`,
    query_params: params(scope, { tz: timeZone }),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    day: string
    provider: string
    item: string
    currency: string
    units: number
    micros: string
    unpriced: number
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    day: r.day,
    provider: r.provider,
    item: r.item,
    currency: r.currency,
    quantity: Number(r.units),
    amount: Number(r.micros) / 1e6,
    unpriced: Number(r.unpriced),
  }))
}

/** What one product spent on one item of one provider in the period. */
export interface UsageCostItem {
  projectId: string
  provider: string
  item: string
  unit: string
  currency: string
  /** Events reported. */
  events: number
  /** Every unit reported, with or without an amount. */
  quantity: number
  /** Of `quantity`, the units sent without an amount, priced by the unit price set in Costs. */
  unpriced: number
  /** In major units of `currency`, exact to the millionth. */
  amount: number
}

/** Reported usage per product, provider and item in the period, the most expensive first. */
export async function usageCostItems(
  client: ClickHouseClient,
  scope: CostScope,
): Promise<UsageCostItem[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT toString(project_id) AS project, provider, item, unit, currency,
        count() AS events, sum(quantity) AS units, sum(amount_micros) AS micros,
        sumIf(quantity, priced = 0) AS unpriced
      FROM usage_costs
      WHERE ${WHERE}
      GROUP BY project_id, provider, item, unit, currency
      ORDER BY micros DESC, events DESC`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    provider: string
    item: string
    unit: string
    currency: string
    events: string
    units: number
    micros: string
    unpriced: number
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    provider: r.provider,
    item: r.item,
    unpriced: Number(r.unpriced),
    unit: r.unit,
    currency: r.currency,
    events: Number(r.events),
    quantity: Number(r.units),
    amount: Number(r.micros) / 1e6,
  }))
}

/** What the apps reported for one customer on one day, provider, item and currency. */
export interface CustomerCostDay {
  projectId: string
  customer: string
  day: string
  currency: string
  /** `$cost` provider and item; empty for model calls. */
  provider: string
  item: string
  /** In major units of `currency`: usage costs plus model calls (in USD). */
  amount: number
  /** Units sent without an amount, priced by the unit price set in Costs. */
  unpriced: number
}

/**
 * Cost per customer and day: `$cost` events and model calls that named a
 * customer. Only what the apps reported can be told apart by customer; bills
 * and fixed costs are not.
 */
export async function customerCostDays(
  client: ClickHouseClient,
  scope: CostScope,
  timeZone: string,
): Promise<CustomerCostDay[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `SELECT project, customer, day, currency, provider, item,
        sum(micros) AS micros, sum(unpriced) AS unpriced FROM (
        SELECT toString(project_id) AS project, customer,
          toString(toDate(timestamp, {tz:String})) AS day, toString(currency) AS currency,
          toString(provider) AS provider, toString(item) AS item, amount_micros AS micros,
          if(priced = 0, quantity, 0) AS unpriced
        FROM usage_costs WHERE ${WHERE} AND customer != ''
        UNION ALL
        SELECT toString(project_id) AS project, customer,
          toString(toDate(timestamp, {tz:String})) AS day, 'USD' AS currency,
          '' AS provider, '' AS item, toInt64(cost_micros) AS micros, toFloat64(0) AS unpriced
        FROM ${aiCallsOnce(WHERE)} WHERE customer != ''
      )
      GROUP BY project, customer, day, currency, provider, item
      HAVING micros != 0 OR unpriced != 0`,
    query_params: params(scope, { tz: timeZone }),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    customer: string
    day: string
    currency: string
    provider: string
    item: string
    micros: string
    unpriced: number
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    customer: r.customer,
    day: r.day,
    currency: r.currency,
    provider: r.provider,
    item: r.item,
    amount: Number(r.micros) / 1e6,
    unpriced: Number(r.unpriced),
  }))
}

/** The last name the app gave each customer, from the `$customer_name` of its events. */
export async function customerNames(
  client: ClickHouseClient,
  scope: CostScope,
): Promise<Map<string, string>> {
  if (scope.projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `SELECT toString(project_id) AS project,
        JSONExtractString(properties, '$customer') AS customer,
        argMax(JSONExtractString(properties, '$customer_name'), timestamp) AS name
      FROM events
      WHERE ${WHERE} AND JSONHas(properties, '$customer_name')
      GROUP BY project, customer
      HAVING customer != '' AND name != ''`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; customer: string; name: string }>()
  return new Map(rows.map((r) => [`${r.project}:${r.customer}`, r.name]))
}

/**
 * Every customer each product named with `$customer` (on any event, `$cost`
 * or AI call) since `since`: the payments a gateway account shared by several
 * products gives to each one, by its "customers" rule.
 */
export async function namedCustomers(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  since: Date,
): Promise<Map<string, string[]>> {
  if (projectIds.length === 0) return new Map()
  const result = await client.query({
    query: `SELECT project, groupUniqArray(100000)(customer) AS customers FROM (
        SELECT toString(project_id) AS project, JSONExtractString(properties, '$customer') AS customer
        FROM events
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
          AND timestamp >= {since:DateTime64(3, 'UTC')} AND JSONHas(properties, '$customer')
        UNION ALL
        SELECT toString(project_id) AS project, customer FROM ai_calls
        WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
          AND timestamp >= {since:DateTime64(3, 'UTC')} AND customer != ''
      )
      WHERE customer != ''
      GROUP BY project`,
    query_params: {
      org: orgId,
      projects: projectIds,
      since: toClickHouseTime(since),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project: string; customers: string[] }>()
  return new Map(rows.map((r) => [r.project, r.customers]))
}
