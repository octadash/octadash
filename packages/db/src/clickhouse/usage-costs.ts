import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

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
  /** Millionths of `currency`. */
  amount_micros: number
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
    values: rows,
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

/** What one product spent on one item of one provider in the period. */
export interface UsageCostItem {
  projectId: string
  provider: string
  item: string
  unit: string
  currency: string
  /** Events reported. */
  events: number
  quantity: number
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
        count() AS events, sum(quantity) AS quantity, sum(amount_micros) AS micros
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
    quantity: number
    micros: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    provider: r.provider,
    item: r.item,
    unit: r.unit,
    currency: r.currency,
    events: Number(r.events),
    quantity: Number(r.quantity),
    amount: Number(r.micros) / 1e6,
  }))
}

/** What the apps reported for one customer on one day, in one currency. */
export interface CustomerCostDay {
  projectId: string
  customer: string
  day: string
  currency: string
  /** In major units of `currency`: usage costs plus model calls (in USD). */
  amount: number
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
    query: `SELECT project, customer, day, currency, sum(micros) AS micros FROM (
        SELECT toString(project_id) AS project, customer,
          toString(toDate(timestamp, {tz:String})) AS day, toString(currency) AS currency,
          amount_micros AS micros
        FROM usage_costs WHERE ${WHERE} AND customer != ''
        UNION ALL
        SELECT toString(project_id) AS project, customer,
          toString(toDate(timestamp, {tz:String})) AS day, 'USD' AS currency,
          toInt64(cost_micros) AS micros
        FROM ai_calls WHERE ${WHERE} AND customer != ''
      )
      GROUP BY project, customer, day, currency
      HAVING micros != 0`,
    query_params: params(scope, { tz: timeZone }),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    customer: string
    day: string
    currency: string
    micros: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    customer: r.customer,
    day: r.day,
    currency: r.currency,
    amount: Number(r.micros) / 1e6,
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
