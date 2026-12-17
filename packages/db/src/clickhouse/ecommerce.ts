import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'
import { CHANNEL_SQL } from './traffic'

/**
 * Store sales read from the standard ecommerce events the apps already send:
 * the Segment and PostHog names ("Order Completed"), their snake case, GA4's
 * (`purchase`) and Shopify's web pixels (`checkout_completed`). Nothing new
 * to install for a store that follows one of them.
 *
 * Every order is counted once, by its order id (`order_id`, GA4's
 * `transaction_id`), so a purchase sent by both the browser and the server is
 * one order. Amounts stay exact decimals and are never added across
 * currencies: each number comes per currency.
 *
 * A visit is a visitor's day, as on Traffic: the steps (viewed a product,
 * added to the cart, started the checkout, bought) are read per visit, and a
 * visit's channel and device come from its first page view.
 */

export const ECOMMERCE_EVENTS = {
  view: ['Product Viewed', 'product_viewed', 'view_item'],
  cart: ['Product Added', 'product_added', 'add_to_cart', 'product_added_to_cart'],
  checkout: ['Checkout Started', 'checkout_started', 'begin_checkout'],
  purchase: ['Order Completed', 'order_completed', 'purchase', 'checkout_completed'],
  refund: ['Order Refunded', 'order_refunded', 'refund'],
} as const

export type EcommerceStep = keyof typeof ECOMMERCE_EVENTS

export const ECOMMERCE_EVENT_NAMES: string[] = Object.values(ECOMMERCE_EVENTS).flat()

export interface EcommerceScope {
  orgId: string
  /** Null: every product of the organization. An empty list matches nothing. */
  projectIds: string[] | null
  from: Date
  to: Date
  /** IANA zone the visit days follow. Default UTC. */
  timeZone?: string
}

/** An exact amount: a decimal string ("1234.5600") in a currency ("" when the app sent none). */
export interface Amount {
  currency: string
  value: string
}

export interface EcommerceSummary {
  orders: number
  buyers: number
  /** Buyers with more than one order in the period, or one before it (within a year). */
  repeatBuyers: number
  /** Per currency, most orders first. */
  revenue: (Amount & { orders: number; average: string })[]
  refunds: { orders: number; amounts: Amount[] }
}

export interface EcommerceFunnel {
  /** Visits with a page view or any ecommerce event. */
  visits: number
  viewed: number
  carted: number
  checkout: number
  purchased: number
  /** Added to the cart, never reached the checkout. */
  abandonedCarts: number
  /** Started the checkout, did not buy. */
  abandonedCheckouts: number
}

export interface EcommerceBreakdownRow {
  /** Empty: not known (direct for channel, server events for device). */
  value: string
  visits: number
  /** Visits that bought. */
  purchased: number
  orders: number
}

export interface EcommerceProductRow {
  id: string
  name: string
  /** Visits that viewed it. */
  views: number
  /** Orders with it. */
  orders: number
  units: number
  revenue: Amount[]
}

export interface EcommerceCouponRow {
  coupon: string
  orders: number
  revenue: Amount[]
  discount: Amount[]
}

const VISITOR = `if(distinct_id != '', distinct_id, visitor_id)`

const names = (step: EcommerceStep) =>
  ECOMMERCE_EVENTS[step].map((n) => `'${n.replace(/'/g, "\\'")}'`).join(', ')

/** A number the app sent as a number or a string, as an exact decimal; null when absent. */
const decimal = (json: string, key: string) =>
  `toDecimal64OrNull(trim(BOTH '"' FROM JSONExtractRaw(${json}, '${key}')), 4)`

/** Items of an order or a view: Segment's `products`, GA4's `items`. */
const ITEMS = `arrayConcat(JSONExtractArrayRaw(properties, 'products'), JSONExtractArrayRaw(properties, 'items'))`
const ITEM_ID = (x: string) =>
  `coalesce(nullIf(JSONExtractString(${x}, 'product_id'), ''), nullIf(JSONExtractString(${x}, 'item_id'), ''), nullIf(JSONExtractString(${x}, 'sku'), ''), nullIf(JSONExtractString(${x}, 'id'), ''), nullIf(JSONExtractString(${x}, 'name'), ''), nullIf(JSONExtractString(${x}, 'item_name'), ''), '')`
const ITEM_NAME = (x: string) =>
  `coalesce(nullIf(JSONExtractString(${x}, 'name'), ''), nullIf(JSONExtractString(${x}, 'item_name'), ''), nullIf(JSONExtractString(${x}, 'title'), ''), '')`
const ITEM_QUANTITY = (x: string) => `ifNull(${decimal(x, 'quantity')}, toDecimal64(1, 4))`
const ITEM_TOTAL = (x: string) =>
  `toDecimal64(ifNull(${decimal(x, 'price')}, toDecimal64(0, 4)) * ${ITEM_QUANTITY(x)}, 4)`

/**
 * What an order is worth: `total`, else `revenue`, else GA4's `value`, else
 * the sum of its items. Segment's `revenue` leaves shipping and tax out, so
 * `total` wins when both are there.
 */
const ORDER_AMOUNT = `coalesce(
  ${decimal('properties', 'total')},
  ${decimal('properties', 'revenue')},
  ${decimal('properties', 'value')},
  ${decimal('properties', 'amount')},
  toDecimal64(arraySum(x -> ${ITEM_TOTAL('x')}, ${ITEMS}), 4))`

const ORDER_ID = `coalesce(
  nullIf(JSONExtractString(properties, 'order_id'), ''),
  nullIf(JSONExtractString(properties, 'transaction_id'), ''),
  nullIf(JSONExtractString(properties, 'orderId'), ''),
  toString(uuid))`

function base(scope: EcommerceScope, from = "{from:DateTime64(3, 'UTC')}") {
  return `org_id = {org:UUID}
    ${scope.projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''}
    AND timestamp >= ${from}
    AND timestamp < {to:DateTime64(3, 'UTC')}`
}

function params(scope: EcommerceScope) {
  return {
    org: scope.orgId,
    projects: scope.projectIds ?? [],
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    before: toClickHouseTime(new Date(scope.from.getTime() - 365 * 86_400_000)),
    tz: scope.timeZone ?? 'UTC',
  }
}

/** Each order once: its first event wins, so a resend or a server copy adds nothing. */
const ORDERS = (scope: EcommerceScope, from?: string) => `
  SELECT
    project_id,
    ${ORDER_ID} AS order_id,
    argMin(${VISITOR}, timestamp) AS buyer,
    min(timestamp) AS at,
    argMin(upper(JSONExtractString(properties, 'currency')), timestamp) AS currency,
    argMin(${ORDER_AMOUNT}, timestamp) AS amount,
    argMin(JSONExtractString(properties, 'coupon'), timestamp) AS coupon,
    argMin(ifNull(${decimal('properties', 'discount')}, toDecimal64(0, 4)), timestamp) AS discount,
    argMin(properties, timestamp) AS props
  FROM events
  WHERE ${base(scope, from)} AND event IN (${names('purchase')})
  GROUP BY project_id, order_id`

const empty = (scope: EcommerceScope) => scope.projectIds?.length === 0

const amounts = (rows: { currency: string; value: string }[]): Amount[] =>
  rows.map((r) => ({ currency: r.currency, value: String(r.value) }))

export async function ecommerceSummary(
  client: ClickHouseClient,
  scope: EcommerceScope,
): Promise<EcommerceSummary> {
  const none: EcommerceSummary = {
    orders: 0,
    buyers: 0,
    repeatBuyers: 0,
    revenue: [],
    refunds: { orders: 0, amounts: [] },
  }
  if (empty(scope)) return none
  const [totals, perCurrency, refunds] = await Promise.all([
    client.query({
      query: `
        WITH orders AS (${ORDERS(scope)}),
          earlier AS (
            SELECT DISTINCT ${VISITOR} AS buyer FROM events
            WHERE ${base(scope, "{before:DateTime64(3, 'UTC')}")}
              AND timestamp < {from:DateTime64(3, 'UTC')}
              AND event IN (${names('purchase')}))
        SELECT
          count() AS orders,
          uniqIf(buyer, buyer != '') AS buyers,
          (SELECT count() FROM (
             SELECT buyer, count() AS n FROM orders WHERE buyer != '' GROUP BY buyer
             HAVING n > 1 OR buyer IN (SELECT buyer FROM earlier))) AS repeatBuyers
        FROM orders`,
      query_params: params(scope),
      format: 'JSONEachRow',
    }),
    client.query({
      query: `
        SELECT currency, toString(sum(amount)) AS value, count() AS orders,
          toString(toDecimal64(sum(amount) / count(), 4)) AS average
        FROM (${ORDERS(scope)})
        GROUP BY currency ORDER BY orders DESC, currency`,
      query_params: params(scope),
      format: 'JSONEachRow',
    }),
    client.query({
      query: `
        SELECT currency, toString(sum(amount)) AS value, count() AS orders FROM (
          SELECT ${ORDER_ID} AS order_id,
            argMin(upper(JSONExtractString(properties, 'currency')), timestamp) AS currency,
            argMin(coalesce(${decimal('properties', 'total')}, ${decimal('properties', 'revenue')}, ${decimal('properties', 'value')}, ${decimal('properties', 'amount')}, toDecimal64(0, 4)), timestamp) AS amount
          FROM events
          WHERE ${base(scope)} AND event IN (${names('refund')})
          GROUP BY project_id, order_id)
        GROUP BY currency ORDER BY orders DESC, currency`,
      query_params: params(scope),
      format: 'JSONEachRow',
    }),
  ])
  const [t] = await totals.json<{ orders: string; buyers: string; repeatBuyers: string }>()
  const money = await perCurrency.json<{
    currency: string
    value: string
    orders: string
    average: string
  }>()
  const back = await refunds.json<{ currency: string; value: string; orders: string }>()
  return {
    orders: Number(t?.orders ?? 0),
    buyers: Number(t?.buyers ?? 0),
    repeatBuyers: Number(t?.repeatBuyers ?? 0),
    revenue: money.map((m) => ({
      currency: m.currency,
      value: m.value,
      orders: Number(m.orders),
      average: m.average,
    })),
    refunds: {
      orders: back.reduce((sum, r) => sum + Number(r.orders), 0),
      amounts: amounts(back),
    },
  }
}

/** The steps of the visits: how many got to each, and where the others stopped. */
export async function ecommerceFunnel(
  client: ClickHouseClient,
  scope: EcommerceScope,
): Promise<EcommerceFunnel> {
  const zero: EcommerceFunnel = {
    visits: 0,
    viewed: 0,
    carted: 0,
    checkout: 0,
    purchased: 0,
    abandonedCarts: 0,
    abandonedCheckouts: 0,
  }
  if (empty(scope)) return zero
  const result = await client.query({
    query: `
      SELECT
        count() AS visits,
        countIf(v) AS viewed,
        countIf(c) AS carted,
        countIf(k) AS checkout,
        countIf(p) AS purchased,
        countIf(c AND NOT k AND NOT p) AS abandonedCarts,
        countIf(k AND NOT p) AS abandonedCheckouts
      FROM (
        SELECT ${VISITOR} AS who, toDate(timestamp, {tz:String}) AS day,
          max(event IN (${names('view')})) AS v,
          max(event IN (${names('cart')})) AS c,
          max(event IN (${names('checkout')})) AS k,
          max(event IN (${names('purchase')})) AS p
        FROM events
        WHERE ${base(scope)} AND is_bot = 0
          AND event IN ('$pageview', '$screen', ${ECOMMERCE_EVENT_NAMES.map((n) => `'${n}'`).join(', ')})
          AND ${VISITOR} != ''
        GROUP BY who, day)`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const [row] = await result.json<Record<keyof EcommerceFunnel, string>>()
  if (!row) return zero
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, Number(value)]),
  ) as unknown as EcommerceFunnel
}

export const ECOMMERCE_DIMENSIONS = {
  channel: CHANNEL_SQL,
  device: 'device',
} as const
export type EcommerceDimension = keyof typeof ECOMMERCE_DIMENSIONS

/** Conversion by the channel or device of the visit (its first page view). */
export async function ecommerceBreakdown(
  client: ClickHouseClient,
  scope: EcommerceScope,
  dimension: EcommerceDimension,
): Promise<EcommerceBreakdownRow[]> {
  if (empty(scope)) return []
  const result = await client.query({
    query: `
      SELECT origin AS value, count() AS visits, countIf(bought > 0) AS purchased,
        sum(bought) AS orders
      FROM (
        SELECT who, day, anyIf(origin, n = 0) AS origin, sum(n) AS bought FROM (
          SELECT ${VISITOR} AS who, toDate(timestamp, {tz:String}) AS day,
            argMin(${ECOMMERCE_DIMENSIONS[dimension]}, timestamp) AS origin, 0 AS n
          FROM events
          WHERE ${base(scope)} AND event IN ('$pageview', '$screen') AND is_bot = 0
            AND ${VISITOR} != ''
          GROUP BY who, day
          UNION ALL
          SELECT buyer AS who, toDate(at, {tz:String}) AS day, '' AS origin, 1 AS n
          FROM (${ORDERS(scope)}) WHERE buyer != '')
        GROUP BY who, day
        HAVING max(n = 0) = 1)
      GROUP BY value
      ORDER BY purchased DESC, visits DESC
      LIMIT 50`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    value: string
    visits: string
    purchased: string
    orders: string
  }>()
  return rows.map((r) => ({
    value: r.value,
    visits: Number(r.visits),
    purchased: Number(r.purchased),
    orders: Number(r.orders),
  }))
}

/** What sells: units, orders and revenue per product, and the visits that viewed it. */
export async function ecommerceProducts(
  client: ClickHouseClient,
  scope: EcommerceScope,
  limit = 50,
): Promise<EcommerceProductRow[]> {
  if (empty(scope)) return []
  const [soldResult, viewedResult] = await Promise.all([
    client.query({
      query: `
        SELECT id, any(name) AS name, currency, uniqExact(order_id) AS orders,
          toString(sum(quantity)) AS units, toString(sum(total)) AS revenue
        FROM (
          SELECT order_id, currency, ${ITEM_ID('item')} AS id, ${ITEM_NAME('item')} AS name,
            ${ITEM_QUANTITY('item')} AS quantity, ${ITEM_TOTAL('item')} AS total
          FROM (${ORDERS(scope)})
          ARRAY JOIN arrayConcat(JSONExtractArrayRaw(props, 'products'), JSONExtractArrayRaw(props, 'items')) AS item)
        WHERE id != ''
        GROUP BY id, currency
        ORDER BY orders DESC
        LIMIT 1000`,
      query_params: params(scope),
      format: 'JSONEachRow',
    }),
    client.query({
      query: `
        SELECT id, any(name) AS name, uniqExact(who, day) AS views FROM (
          SELECT ${VISITOR} AS who, toDate(timestamp, {tz:String}) AS day,
            arrayJoin(if(empty(${ITEMS}), [properties], ${ITEMS})) AS item,
            ${ITEM_ID('item')} AS id, ${ITEM_NAME('item')} AS name
          FROM events
          WHERE ${base(scope)} AND event IN (${names('view')}) AND is_bot = 0)
        WHERE id != ''
        GROUP BY id
        ORDER BY views DESC
        LIMIT 1000`,
      query_params: params(scope),
      format: 'JSONEachRow',
    }),
  ])
  const sold = await soldResult.json<{
    id: string
    name: string
    currency: string
    orders: string
    units: string
    revenue: string
  }>()
  const viewed = await viewedResult.json<{ id: string; name: string; views: string }>()
  const byId = new Map<string, EcommerceProductRow>()
  const row = (id: string, name: string) => {
    const found = byId.get(id) ?? { id, name, views: 0, orders: 0, units: 0, revenue: [] }
    if (!found.name && name) found.name = name
    byId.set(id, found)
    return found
  }
  for (const s of sold) {
    const r = row(s.id, s.name)
    // An order has one currency, so its count per currency adds up.
    r.orders += Number(s.orders)
    r.units += Number(s.units)
    r.revenue.push({ currency: s.currency, value: s.revenue })
  }
  for (const v of viewed) row(v.id, v.name).views = Number(v.views)
  return [...byId.values()]
    .sort((a, b) => b.orders - a.orders || b.views - a.views || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, Math.min(limit, 200)))
}

/** Coupons used: orders, revenue and discount per code. */
export async function ecommerceCoupons(
  client: ClickHouseClient,
  scope: EcommerceScope,
): Promise<EcommerceCouponRow[]> {
  if (empty(scope)) return []
  const result = await client.query({
    query: `
      SELECT coupon, currency, count() AS orders,
        toString(sum(amount)) AS revenue, toString(sum(discount)) AS discount
      FROM (${ORDERS(scope)})
      WHERE coupon != ''
      GROUP BY coupon, currency
      ORDER BY orders DESC, coupon
      LIMIT 200`,
    query_params: params(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    coupon: string
    currency: string
    orders: string
    revenue: string
    discount: string
  }>()
  const byCode = new Map<string, EcommerceCouponRow>()
  for (const r of rows) {
    const row = byCode.get(r.coupon) ?? { coupon: r.coupon, orders: 0, revenue: [], discount: [] }
    row.orders += Number(r.orders)
    row.revenue.push({ currency: r.currency, value: r.revenue })
    row.discount.push({ currency: r.currency, value: r.discount })
    byCode.set(r.coupon, row)
  }
  return [...byCode.values()].slice(0, 50)
}
