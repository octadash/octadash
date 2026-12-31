import { createHash } from 'node:crypto'
import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { stamped } from './inserted'

/**
 * What a payment brought in: the amount without the tax the customer paid
 * with it, which is collected for the government. A payment whose gateway
 * did not say its tax counts whole.
 */
export const NET_AMOUNT = 'amount - ifNull(tax, 0)'
/** The refunded part without its tax: a refund gives the tax back in the same share. */
export const NET_REFUNDED =
  'if(amount > 0, intDiv(refunded * (amount - ifNull(tax, 0)), amount), 0)'
/** The tax kept from a payment: its tax less the share given back. */
export const TAX_KEPT =
  'if(amount > 0, ifNull(tax, 0) - intDiv(refunded * ifNull(tax, 0), amount), 0)'

/** One row of `payments`. Times as "2026-11-28 01:12:04.218", UTC. */
export interface PaymentRow {
  org_id: string
  project_id: string
  connection_id: string
  gateway: string
  id: string
  status: string
  amount: number
  refunded: number
  fee: number | null
  /** Tax the customer paid with it, not revenue; null when not said (ClickHouse migration 0029). */
  tax?: number | null
  currency: string
  method: string
  customer: string
  subscription_id: string
  at: string
  failure: string
  /** A chargeback: open, won, lost, or '' (ClickHouse migration 0027). */
  dispute?: string
  /** The gateway's plan or product, '' when none (migration 0028). */
  plan?: string
  /** ISO 3166 code of the buyer's country, '' when not known (migration 0028). */
  country?: string
  updated_at: string
}

export interface SubscriptionRow {
  org_id: string
  project_id: string
  connection_id: string
  gateway: string
  id: string
  status: string
  mrr: number
  currency: string
  customer: string
  started_at: string
  canceled_at: string | null
  /** voluntary, involuntary, or empty when not known. */
  end_reason?: string
  /** When the free trial ends or ended; null without one (ClickHouse migration 0027). */
  trial_end?: string | null
  /** The gateway's plan or product, '' when none (migration 0028). */
  plan?: string
  /** The store a RevenueCat subscription is sold in, '' for the gateway itself (migration 0028). */
  store?: string
  /** The reason the gateway gives for the end, '' when none (migration 0028). */
  cancel_reason?: string
  updated_at: string
}

/** One price a subscription had, from when Octadash saw it (migration 0022). */
export interface SubscriptionVersionRow {
  org_id: string
  project_id: string
  connection_id: string
  gateway: string
  id: string
  valid_from: string
  status: string
  mrr: number
  currency: string
}

export async function insertPayments(client: ClickHouseClient, rows: PaymentRow[]) {
  if (rows.length === 0) return
  await client.insert({ table: 'payments', values: stamped(rows), format: 'JSONEachRow' })
}

export async function insertSubscriptions(client: ClickHouseClient, rows: SubscriptionRow[]) {
  if (rows.length === 0) return
  await client.insert({ table: 'subscriptions', values: rows, format: 'JSONEachRow' })
}

const iso = (value: string) => new Date(value.endsWith('Z') ? value : `${value}Z`)

/**
 * When each of these subscriptions was first seen ended, for gateways that do
 * not say (Asaas): a later sync must not move the date forward.
 */
/** What Octadash already kept of these subscriptions, to fill what a newer read leaves out. */
export interface KnownSubscription {
  /** The earliest start seen. */
  startedAt: Date
  /** The first end seen, or null when none was. */
  endedAt: Date | null
  /** The last price per month seen above zero, or null when none was. */
  mrr: number | null
  currency: string
  /** Why it ended, once a read said it. */
  endReason?: string
  /** When its trial ends or ended, once a read said it. */
  trialEnd?: Date | null
  /** The reason the gateway gave for the end, once a read said it. */
  cancelReason?: string
}

export async function knownSubscriptions(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
  ids: string[],
): Promise<Map<string, KnownSubscription>> {
  if (ids.length === 0) return new Map()
  const result = await client.query({
    query: `
      SELECT
        id,
        min(started_at) AS started,
        min(canceled_at) AS ended,
        countIf(mrr > 0) AS priced,
        argMaxIf(mrr, updated_at, mrr > 0) AS last_mrr,
        argMaxIf(currency, updated_at, mrr > 0) AS last_currency,
        argMaxIf(end_reason, updated_at, end_reason != '') AS last_reason,
        max(trial_end) AS trial_end,
        argMaxIf(cancel_reason, updated_at, cancel_reason != '') AS cancel_reason
      FROM subscriptions
      WHERE org_id = {org:UUID} AND connection_id = {connection:UUID} AND id IN {ids:Array(String)}
      GROUP BY id`,
    query_params: { org: orgId, connection: connectionId, ids },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    id: string
    started: string
    ended: string | null
    priced: string
    last_mrr: string
    last_currency: string
    last_reason: string
    trial_end: string | null
    cancel_reason: string
  }>()
  return new Map(
    rows.map((r) => [
      r.id,
      {
        startedAt: iso(r.started),
        endedAt: r.ended ? iso(r.ended) : null,
        mrr: Number(r.priced) > 0 ? Number(r.last_mrr) : null,
        currency: r.last_currency,
        endReason: r.last_reason,
        trialEnd: r.trial_end ? iso(r.trial_end) : null,
        cancelReason: r.cancel_reason,
      },
    ]),
  )
}

export interface MoneyScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
}

const IN_SCOPE = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}`

const scopeParams = (scope: MoneyScope) => ({
  org: scope.orgId,
  projects: scope.projectIds,
  from: toClickHouseTime(scope.from),
  to: toClickHouseTime(scope.to),
})

/** Per product, local hour or day, and currency: what came in, went back and failed. */
export interface PaymentDay {
  projectId: string
  /** Start of the bucket (local hour or day) the row covers. */
  at: Date
  /** "2026-11-28" in the organization's time zone. */
  day: string
  currency: string
  /**
   * Charged and paid (including what was refunded later), in minor units,
   * without the tax the customer paid with it.
   */
  paid: number
  /** Given back, without the tax that went back with it. */
  refunded: number
  fee: number
  /** Tax customers paid on top, less what went back with refunds: not revenue. */
  tax: number
  paidCount: number
  failedCount: number
  /** The part of `paid` not tied to a subscription: one-off sales, credit packs. */
  oneOffPaid: number
  oneOffCount: number
}

export async function paymentDays(
  client: ClickHouseClient,
  scope: MoneyScope,
  timeZone: string,
  bucket: 'hour' | 'day' = 'day',
): Promise<PaymentDay[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        project_id,
        ${bucket === 'hour' ? 'toStartOfHour' : 'toStartOfDay'}(at, {tz:String}) AS start,
        toString(toDate(at, {tz:String})) AS day,
        currency,
        sumIf(${NET_AMOUNT}, status IN ('paid', 'refunded')) AS net_paid,
        sum(${NET_REFUNDED}) AS net_refunded,
        sumIf(ifNull(fee, 0), status IN ('paid', 'refunded')) AS fees,
        sumIf(${TAX_KEPT}, status IN ('paid', 'refunded')) AS tax_kept,
        countIf(status IN ('paid', 'refunded')) AS paid_count,
        countIf(status = 'failed') AS failed_count,
        sumIf(${NET_AMOUNT}, status IN ('paid', 'refunded') AND subscription_id = '') AS one_off_paid,
        countIf(status IN ('paid', 'refunded') AND subscription_id = '') AS one_off_count
      FROM payments FINAL
      WHERE ${IN_SCOPE}
        AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY project_id, start, day, currency
      ORDER BY start`,
    query_params: { ...scopeParams(scope), tz: timeZone },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project_id: string
    start: string
    day: string
    currency: string
    net_paid: string
    net_refunded: string
    fees: string
    tax_kept: string
    paid_count: string
    failed_count: string
    one_off_paid: string
    one_off_count: string
  }>()
  return rows.map((r) => ({
    projectId: r.project_id,
    at: iso(r.start),
    day: r.day,
    currency: r.currency,
    paid: Number(r.net_paid),
    refunded: Number(r.net_refunded),
    fee: Number(r.fees),
    tax: Number(r.tax_kept),
    paidCount: Number(r.paid_count),
    failedCount: Number(r.failed_count),
    oneOffPaid: Number(r.one_off_paid),
    oneOffCount: Number(r.one_off_count),
  }))
}

/**
 * How each product is paid for, read from what it sold in the last year:
 * subscriptions (`recurring`), payments with no subscription such as one-off
 * sales and credit packs (`oneOff`), or both. Money picks its numbers from
 * this, so a product sold one purchase at a time never shows an MRR of zero.
 */
export interface PaymentKind {
  projectId: string
  recurring: boolean
  oneOff: boolean
}

export async function paymentKinds(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  since: Date,
): Promise<PaymentKind[]> {
  if (projectIds.length === 0) return []
  const params = { org: orgId, projects: projectIds, since: toClickHouseTime(since) }
  const [payments, subscriptions] = await Promise.all([
    client
      .query({
        query: `
          SELECT
            project_id,
            countIf(subscription_id != '') > 0 AS recurring,
            countIf(subscription_id = '') > 0 AS one_off
          FROM payments FINAL
          WHERE ${IN_SCOPE} AND status IN ('paid', 'refunded')
            AND at >= {since:DateTime64(3, 'UTC')}
          GROUP BY project_id`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ project_id: string; recurring: number; one_off: number }>()),
    client
      .query({
        query: `
          SELECT DISTINCT project_id
          FROM subscriptions FINAL
          WHERE ${IN_SCOPE} AND status != 'trialing'
            AND (canceled_at IS NULL OR canceled_at >= {since:DateTime64(3, 'UTC')})`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<{ project_id: string }>()),
  ])
  const kinds = new Map<string, PaymentKind>()
  const of = (projectId: string) => {
    const kind = kinds.get(projectId) ?? { projectId, recurring: false, oneOff: false }
    kinds.set(projectId, kind)
    return kind
  }
  for (const r of payments) {
    const kind = of(r.project_id)
    kind.recurring ||= Number(r.recurring) > 0
    kind.oneOff ||= Number(r.one_off) > 0
  }
  for (const r of subscriptions) of(r.project_id).recurring = true
  return [...kinds.values()]
}

export interface BuyerCounts {
  projectId: string
  /** Customers who paid for something outside a subscription in the period. */
  buyers: number
  /** Of those, the ones who had already paid before the period. */
  returning: number
}

/**
 * Who bought in the period, for products sold one purchase at a time.
 * Payments with no customer (a guest checkout) count in revenue, not here.
 */
export async function buyerCounts(
  client: ClickHouseClient,
  scope: MoneyScope,
): Promise<BuyerCounts[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        project_id,
        uniqExact(customer) AS buyers,
        uniqExactIf(customer, (project_id, customer) IN (
          SELECT project_id, customer FROM payments FINAL
          WHERE ${IN_SCOPE} AND subscription_id = '' AND customer != ''
            AND status IN ('paid', 'refunded') AND at < {from:DateTime64(3, 'UTC')}
        )) AS returning
      FROM payments FINAL
      WHERE ${IN_SCOPE} AND subscription_id = '' AND customer != ''
        AND status IN ('paid', 'refunded')
        AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY project_id`,
    query_params: scopeParams(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{ project_id: string; buyers: string; returning: string }>()
  return rows.map((r) => ({
    projectId: r.project_id,
    buyers: Number(r.buyers),
    returning: Number(r.returning),
  }))
}

export interface MrrPoint {
  at: Date
  projectId: string
  currency: string
  /** Minor units per month. */
  mrr: number
  /** Subscriptions counted. */
  count: number
  /** Customers paying. */
  customers: number
}

/**
 * Subscriptions in scope without trials, each with the prices it had
 * (`vs`: (valid_from, mrr) from `subscription_versions`), for MRR at a moment.
 * Versions are read by connection and id: a subscription moved to another
 * product keeps its history.
 */
export const PRICED = `
  SELECT
    s.project_id AS project_id,
    s.connection_id AS connection_id,
    s.id AS id,
    s.currency AS currency,
    if(s.customer = '', s.id, s.customer) AS who,
    s.started_at AS started_at,
    s.canceled_at AS canceled_at,
    s.end_reason AS end_reason,
    s.mrr AS mrr,
    s.gateway AS gateway,
    s.plan AS plan,
    s.store AS store,
    v.vs AS vs
  FROM (SELECT * FROM subscriptions FINAL WHERE ${IN_SCOPE} AND status != 'trialing') AS s
  LEFT JOIN (
    SELECT connection_id, id, groupArray((valid_from, mrr)) AS vs
    FROM subscription_versions FINAL
    WHERE org_id = {org:UUID}
    GROUP BY connection_id, id
  ) AS v ON s.connection_id = v.connection_id AND s.id = v.id`

/**
 * The price per month a subscription had at `t`: the newest priced version
 * by then, or its current price when none says (it was first seen later).
 * Zero when it was not active at `t`.
 */
export const priceAt = (t: string) => `
  if(started_at <= ${t} AND (canceled_at IS NULL OR canceled_at > ${t}),
    if(empty(arrayFilter(x -> x.1 <= ${t} AND x.2 > 0, vs)), mrr,
      arraySort(x -> x.1, arrayFilter(x -> x.1 <= ${t} AND x.2 > 0, vs))[-1].2),
    0)`

/**
 * MRR at each of these moments: subscriptions started by then and not yet
 * ended, without trials, each at the price it had then (from when Octadash
 * saw it; before that, the first price seen).
 */
export async function mrrAt(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  times: Date[],
): Promise<MrrPoint[]> {
  if (projectIds.length === 0 || times.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        t,
        project_id,
        currency,
        sum(price) AS mrr,
        count() AS count,
        uniqExact(who) AS customers
      FROM (
        SELECT t, project_id, currency, who, ${priceAt('t')} AS price, started_at, canceled_at
        FROM (${PRICED})
        ARRAY JOIN {times:Array(DateTime64(3, 'UTC'))} AS t
      )
      WHERE started_at <= t AND (canceled_at IS NULL OR canceled_at > t)
      GROUP BY t, project_id, currency
      ORDER BY t`,
    query_params: {
      org: orgId,
      projects: projectIds,
      // The same moment twice (30 days ago is also where a 30-day period starts)
      // would count every subscription twice at it.
      times: [...new Set(times.map((t) => t.getTime()))].map((t) => toClickHouseTime(new Date(t))),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    t: string
    project_id: string
    currency: string
    mrr: string
    count: string
    customers: string
  }>()
  return rows.map((r) => ({
    at: iso(r.t),
    projectId: r.project_id,
    currency: r.currency,
    mrr: Number(r.mrr),
    count: Number(r.count),
    customers: Number(r.customers),
  }))
}

export interface SubscriptionChanges {
  projectId: string
  /** Active when the period began. */
  atStart: number
  started: number
  ended: number
}

/** New and ended subscriptions in the period, per product, for New subscriptions and Churn. */
export async function subscriptionChanges(
  client: ClickHouseClient,
  scope: MoneyScope,
): Promise<SubscriptionChanges[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        project_id,
        countIf(started_at < {from:DateTime64(3, 'UTC')}
          AND (canceled_at IS NULL OR canceled_at >= {from:DateTime64(3, 'UTC')})) AS at_start,
        countIf(started_at >= {from:DateTime64(3, 'UTC')} AND started_at < {to:DateTime64(3, 'UTC')}) AS started,
        countIf(canceled_at >= {from:DateTime64(3, 'UTC')} AND canceled_at < {to:DateTime64(3, 'UTC')}
          AND started_at < {from:DateTime64(3, 'UTC')}) AS ended
      FROM subscriptions FINAL
      WHERE ${IN_SCOPE} AND status != 'trialing'
      GROUP BY project_id`,
    query_params: scopeParams(scope),
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project_id: string
    at_start: string
    started: string
    ended: string
  }>()
  return rows.map((r) => ({
    projectId: r.project_id,
    atStart: Number(r.at_start),
    started: Number(r.started),
    ended: Number(r.ended),
  }))
}

export interface MrrMovement {
  /** The period: [from, to). */
  from: Date
  to: Date
  projectId: string
  currency: string
  /** MRR when the period began and when it ended, minor units per month. */
  start: number
  end: number
  /** Customers with no MRR at the start who never paid a subscription before. */
  newMrr: number
  /** Customers with no MRR at the start who had a subscription before. */
  reactivation: number
  /** Customers paying more at the end than at the start. */
  expansion: number
  /** Customers paying less at the end, but still paying. */
  contraction: number
  /** Customers paying at the start and nothing at the end. */
  churn: number
  /** The part of churn whose subscription ended because a payment failed. */
  involuntary: number
  customers: {
    new: number
    reactivated: number
    expanded: number
    contracted: number
    churned: number
  }
}

/** Days before a subscription ended in which a failed charge, not paid after, makes the end involuntary. */
export const FAILED_BEFORE_END_DAYS = 30

/**
 * How MRR moved in each period, per product and currency: start + new +
 * reactivation + expansion - contraction - churn = end. Per customer, so a
 * plan swap that ends one subscription and starts another is an expansion or
 * contraction, not churn plus new. Churn is involuntary when the gateway said
 * a payment failed, or, when it did not say, when a charge for that
 * subscription failed in the 30 days before it ended and none was paid after;
 * the rest is voluntary.
 */
export async function mrrMovements(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  periods: { from: Date; to: Date }[],
): Promise<MrrMovement[]> {
  if (projectIds.length === 0 || periods.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        f, t, project_id, currency,
        sum(a) AS start, sum(b) AS end,
        sumIf(b, a = 0 AND b > 0 AND first >= f) AS new_mrr,
        sumIf(b, a = 0 AND b > 0 AND first < f) AS reactivation,
        sumIf(b - a, a > 0 AND b > a) AS expansion,
        sumIf(a - b, a > 0 AND b > 0 AND b < a) AS contraction,
        sumIf(a, a > 0 AND b = 0) AS churn,
        sumIf(least(lost, a), a > 0 AND b = 0) AS involuntary,
        countIf(a = 0 AND b > 0 AND first >= f) AS new_count,
        countIf(a = 0 AND b > 0 AND first < f) AS reactivated_count,
        countIf(a > 0 AND b > a) AS expanded_count,
        countIf(a > 0 AND b > 0 AND b < a) AS contracted_count,
        countIf(a > 0 AND b = 0) AS churned_count
      FROM (
        SELECT
          f, t, project_id, currency, who,
          sum(at_from) AS a, sum(at_to) AS b, min(started_at) AS first,
          sumIf(at_from, ifNull(canceled_at >= f AND canceled_at < t, 0) AND involuntary) AS lost
        FROM (
          SELECT
            p.1 AS f, p.2 AS t, project_id, currency, who, started_at, canceled_at,
            ${priceAt('p.1')} AS at_from,
            ${priceAt('p.2')} AS at_to,
            ifNull(end_reason = 'involuntary' OR (end_reason = '' AND canceled_at IS NOT NULL
              AND failed_at > canceled_at - INTERVAL ${FAILED_BEFORE_END_DAYS} DAY
              AND failed_at <= canceled_at + INTERVAL 1 DAY
              AND paid_at < failed_at), 0) AS involuntary
          FROM (
            SELECT priced.*, pay.failed_at AS failed_at, pay.paid_at AS paid_at
            FROM (${PRICED}) AS priced
            LEFT JOIN (
              SELECT connection_id, subscription_id,
                maxIf(at, status = 'failed') AS failed_at,
                maxIf(at, status IN ('paid', 'refunded')) AS paid_at
              FROM payments FINAL
              WHERE ${IN_SCOPE} AND subscription_id != ''
              GROUP BY connection_id, subscription_id
            ) AS pay ON priced.connection_id = pay.connection_id AND priced.id = pay.subscription_id
          )
          ARRAY JOIN arrayZip({froms:Array(DateTime64(3, 'UTC'))}, {tos:Array(DateTime64(3, 'UTC'))}) AS p
          WHERE started_at < p.2
        )
        GROUP BY f, t, project_id, currency, who
      )
      GROUP BY f, t, project_id, currency
      ORDER BY f, project_id, currency`,
    query_params: {
      org: orgId,
      projects: projectIds,
      froms: periods.map((p) => toClickHouseTime(p.from)),
      tos: periods.map((p) => toClickHouseTime(p.to)),
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<Record<string, string>>()
  const n = (r: Record<string, string>, k: string) => Number(r[k] ?? 0)
  return rows.map((r) => ({
    from: iso(r.f as string),
    to: iso(r.t as string),
    projectId: r.project_id as string,
    currency: r.currency as string,
    start: n(r, 'start'),
    end: n(r, 'end'),
    newMrr: n(r, 'new_mrr'),
    reactivation: n(r, 'reactivation'),
    expansion: n(r, 'expansion'),
    contraction: n(r, 'contraction'),
    churn: n(r, 'churn'),
    involuntary: n(r, 'involuntary'),
    customers: {
      new: n(r, 'new_count'),
      reactivated: n(r, 'reactivated_count'),
      expanded: n(r, 'expanded_count'),
      contracted: n(r, 'contracted_count'),
      churned: n(r, 'churned_count'),
    },
  }))
}

export interface PaymentRate {
  orgId: string
  projectId: string
  paid: number
  failed: number
}

/**
 * Charges paid and failed since `since`, per product. `orgId` null reads every
 * organization, for the "Payments failing" check.
 */
export async function paymentRates(
  client: ClickHouseClient,
  since: Date,
  scope: { orgId: string; projectIds: string[] } | null = null,
): Promise<PaymentRate[]> {
  if (scope && scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT
        org_id,
        project_id,
        countIf(status IN ('paid', 'refunded')) AS paid,
        countIf(status = 'failed') AS failed
      FROM payments FINAL
      WHERE at >= {since:DateTime64(3, 'UTC')} ${scope ? `AND ${IN_SCOPE}` : ''}
      GROUP BY org_id, project_id`,
    query_params: {
      since: toClickHouseTime(since),
      ...(scope ? { org: scope.orgId, projects: scope.projectIds } : {}),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    org_id: string
    project_id: string
    paid: string
    failed: string
  }>()
  return rows.map((r) => ({
    orgId: r.org_id,
    projectId: r.project_id,
    paid: Number(r.paid),
    failed: Number(r.failed),
  }))
}

export interface LatestPayment {
  projectId: string
  gateway: string
  id: string
  status: string
  /** Charged, tax included. */
  amount: number
  /** The tax in it, when the gateway said. */
  tax: number | null
  currency: string
  method: string
  subscription: boolean
  at: Date
  failure: string
}

/** The newest payments, for the live list. */
export async function latestPayments(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  limit = 20,
): Promise<LatestPayment[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT project_id, gateway, id, status, amount, tax, currency, method, subscription_id, at, failure
      FROM payments FINAL
      WHERE ${IN_SCOPE}
      ORDER BY at DESC
      LIMIT {limit:UInt32}`,
    query_params: { org: orgId, projects: projectIds, limit },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project_id: string
    gateway: string
    id: string
    status: string
    amount: string
    tax: string | null
    currency: string
    method: string
    subscription_id: string
    at: string
    failure: string
  }>()
  return rows.map((r) => ({
    projectId: r.project_id,
    gateway: r.gateway,
    id: r.id,
    status: r.status,
    amount: Number(r.amount),
    tax: r.tax === null ? null : Number(r.tax),
    currency: r.currency,
    method: r.method,
    subscription: r.subscription_id !== '',
    at: iso(r.at),
    failure: r.failure,
  }))
}

/**
 * Removes the payments and subscriptions a connection brought, when it is
 * deleted or read again. Its kept webhooks stay (`deleteMoneyEvents` removes
 * them with the connection). ClickHouse runs it in the background.
 */
export async function deleteConnectionData(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
) {
  for (const table of ['payments', 'subscriptions']) {
    await client.command({
      query: `ALTER TABLE ${table} DELETE WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}`,
      query_params: { org: orgId, connection: connectionId },
    })
  }
}

/** A payment as the gateways give it (see @octadash/integrations money types). */
export interface StorablePayment {
  id: string
  status: string
  amount: number
  refunded: number
  fee: number | null
  tax?: number | null
  currency: string
  method: string
  customer: string
  subscriptionId: string
  at: Date
  failure: string
  products: string[]
  tag: string
  dispute?: string
  /** The plan; the first product when absent. */
  plan?: string
  /** ISO 3166 country code of the buyer. */
  country?: string
}

export interface StorableSubscription {
  id: string
  status: string
  /** null: not said this time, so the last price seen stays. */
  mrr: number | null
  currency: string
  customer: string
  startedAt: Date
  canceledAt: Date | null
  /** voluntary (the customer canceled) or involuntary (a payment failed), when the gateway says. */
  endReason?: 'voluntary' | 'involuntary' | ''
  /** When its trial ends or ended; null: none; absent: not said this time. */
  trialEnd?: Date | null
  /** The reason the gateway gives for the end; absent: not said this time. */
  cancelReason?: string
  /** The plan; the first product when absent. */
  plan?: string
  /** The store it is sold in (RevenueCat). */
  store?: string
  products: string[]
  tag: string
}

/**
 * A subscription as read now, with what was kept of it before: the earliest
 * start, the first end, and the last price when this read does not say it.
 */
export function mergeSubscription<T extends StorableSubscription>(
  before: KnownSubscription | undefined,
  s: T,
): T {
  if (!before) return s
  const canceledAt =
    s.canceledAt && before.endedAt && before.endedAt < s.canceledAt ? before.endedAt : s.canceledAt
  const startedAt = before.startedAt < s.startedAt ? before.startedAt : s.startedAt
  const unpriced = s.mrr === null
  return {
    ...s,
    startedAt,
    canceledAt,
    mrr: unpriced ? before.mrr : s.mrr,
    currency: s.currency || (unpriced ? before.currency : ''),
    endReason: s.endReason || (before.endReason as StorableSubscription['endReason']) || '',
    trialEnd: s.trialEnd === undefined ? (before.trialEnd ?? null) : s.trialEnd,
    cancelReason: s.cancelReason || before.cancelReason || '',
  }
}

/** What `mergeSubscription` keeps after this version, for the next one. */
export function keptOf(
  before: KnownSubscription | undefined,
  s: StorableSubscription,
): KnownSubscription {
  const merged = mergeSubscription(before, s)
  const ends = [before?.endedAt, merged.canceledAt].filter((d): d is Date => !!d)
  const priced = merged.mrr !== null && merged.mrr > 0
  const endReason = merged.endReason || before?.endReason || ''
  const cancelReason = merged.cancelReason || before?.cancelReason || ''
  return {
    startedAt: merged.startedAt,
    endedAt: ends.length > 0 ? new Date(Math.min(...ends.map((d) => d.getTime()))) : null,
    mrr: priced ? merged.mrr : (before?.mrr ?? null),
    currency: priced ? merged.currency : (before?.currency ?? merged.currency),
    ...(endReason ? { endReason } : {}),
    ...(merged.trialEnd ? { trialEnd: merged.trialEnd } : {}),
    ...(cancelReason ? { cancelReason } : {}),
  }
}

/** One webhook as it arrived (see the money_events migration). */
export interface MoneyEventRow {
  org_id: string
  connection_id: string
  gateway: string
  id: string
  received_at: string
  body: string
  facts: string
}

export async function insertMoneyEvent(client: ClickHouseClient, row: MoneyEventRow) {
  await client.insert({ table: 'money_events', values: [row], format: 'JSONEachRow' })
}

/** A connection's webhooks in the order they arrived, a page at a time. */
export async function* moneyEvents(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
  page = 1000,
): AsyncGenerator<{ id: string; receivedAt: Date; body: string; facts: string }[]> {
  let after = { at: '1970-01-01 00:00:00.000', id: '' }
  for (;;) {
    const result = await client.query({
      query: `
        SELECT id, received_at, body, facts
        FROM money_events FINAL
        WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}
          AND (received_at, id) > ({at:DateTime64(3, 'UTC')}, {id:String})
        ORDER BY received_at, id
        LIMIT {page:UInt32}`,
      query_params: { org: orgId, connection: connectionId, at: after.at, id: after.id, page },
      format: 'JSONEachRow',
    })
    const rows = await result.json<{
      id: string
      received_at: string
      body: string
      facts: string
    }>()
    if (rows.length === 0) return
    yield rows.map((r) => ({
      id: r.id,
      receivedAt: new Date(`${r.received_at.replace(' ', 'T')}Z`),
      body: r.body,
      facts: r.facts,
    }))
    const last = rows[rows.length - 1] as (typeof rows)[number]
    after = { at: last.received_at, id: last.id }
    if (rows.length < page) return
  }
}

/** Removes a connection's webhooks: only when the connection itself goes. */
export async function deleteMoneyEvents(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
) {
  await client.command({
    query: `ALTER TABLE money_events DELETE WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}`,
    query_params: { org: orgId, connection: connectionId },
  })
}

/**
 * How a gateway's customer id is kept: hashed with its connection. Cost per
 * customer hashes the app's `$customer` the same way to find its payments.
 */
export const customerHash = (connectionId: string, customer: string) =>
  customer
    ? createHash('sha256').update(`${connectionId}:${customer}`).digest('hex').slice(0, 32)
    : ''

/** The plan an item is counted under: the one the gateway names, else its first product. */
const planOf = (item: { plan?: string; products: string[] }) => item.plan || item.products[0] || ''

/** The country and fee already kept for these payments, for those that have one. */
async function knownDetails(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
  ids: string[],
): Promise<Map<string, { country: string; fee: number | null }>> {
  if (ids.length === 0) return new Map()
  const result = await client.query({
    query: `
      SELECT id,
        argMaxIf(country, updated_at, country != '') AS known_country,
        argMaxIf(fee, updated_at, fee IS NOT NULL) AS known_fee
      FROM payments
      WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}
        AND id IN {ids:Array(String)} AND (country != '' OR fee IS NOT NULL)
      GROUP BY id`,
    query_params: { org: orgId, connection: connectionId, ids },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    id: string
    known_country: string
    known_fee: string | number | null
  }>()
  return new Map(
    rows.map((r) => [
      r.id,
      { country: r.known_country, fee: r.known_fee === null ? null : Number(r.known_fee) },
    ]),
  )
}

/**
 * Writes what a gateway gave: each item goes to the product `projectOf`
 * picks, and items no product picks are left out. A subscription keeps the
 * earliest start and the first end date Octadash saw for it, and its last
 * price when a gateway does not say it again (`mrr` null). Returns how many rows were written.
 */
export async function storeMoney(
  client: ClickHouseClient,
  connection: { orgId: string; connectionId: string; gateway: string },
  projectOf: (item: {
    products: string[]
    tag: string
    customer: string
    app?: string
  }) => string | null,
  items: { payments: StorablePayment[]; subscriptions: StorableSubscription[] },
  now = new Date(),
): Promise<{ payments: number; subscriptions: number }> {
  const base = {
    org_id: connection.orgId,
    connection_id: connection.connectionId,
    gateway: connection.gateway,
    updated_at: toClickHouseTime(now),
  }
  // A webhook may not say the country a read said before (Paddle's), nor a
  // read the fee a webhook said (AbacatePay's): keep them.
  const details = await knownDetails(
    client,
    connection.orgId,
    connection.connectionId,
    items.payments.filter((p) => !p.country || p.fee === null).map((p) => p.id),
  )
  const payments: PaymentRow[] = []
  for (const p of items.payments) {
    const project = projectOf(p)
    if (!project) continue
    payments.push({
      ...base,
      project_id: project,
      id: p.id,
      status: p.status,
      amount: p.amount,
      refunded: p.refunded,
      fee: p.fee ?? details.get(p.id)?.fee ?? null,
      tax: p.tax ?? null,
      currency: p.currency,
      method: p.method,
      customer: customerHash(connection.connectionId, p.customer),
      subscription_id: p.subscriptionId,
      at: toClickHouseTime(p.at),
      failure: p.failure,
      dispute: p.dispute ?? '',
      plan: planOf(p),
      country: (p.country || details.get(p.id)?.country || '').toUpperCase(),
    })
  }
  const known = await knownSubscriptions(
    client,
    connection.orgId,
    connection.connectionId,
    items.subscriptions.map((s) => s.id),
  )
  const subscriptions: SubscriptionRow[] = []
  const versions: SubscriptionVersionRow[] = []
  for (const item of items.subscriptions) {
    const project = projectOf(item)
    if (!project) continue
    const before = known.get(item.id)
    const s = mergeSubscription(before, item)
    const mrr = s.mrr ?? 0
    // A new subscription starts its history at its start; a new price, when seen.
    if (!before || (mrr > 0 && (mrr !== before.mrr || s.currency !== before.currency)))
      versions.push({
        org_id: connection.orgId,
        project_id: project,
        connection_id: connection.connectionId,
        gateway: connection.gateway,
        id: s.id,
        valid_from: toClickHouseTime(before ? now : s.startedAt),
        status: s.status,
        mrr,
        currency: s.currency,
      })
    subscriptions.push({
      ...base,
      project_id: project,
      id: s.id,
      status: s.status,
      mrr: s.mrr ?? 0,
      currency: s.currency,
      customer: customerHash(connection.connectionId, s.customer),
      started_at: toClickHouseTime(s.startedAt),
      canceled_at: s.canceledAt ? toClickHouseTime(s.canceledAt) : null,
      end_reason: s.endReason ?? '',
      trial_end: s.trialEnd ? toClickHouseTime(s.trialEnd) : null,
      plan: planOf(s),
      store: s.store ?? '',
      cancel_reason: s.cancelReason ?? '',
    })
  }
  await insertPayments(client, payments)
  await insertSubscriptions(client, subscriptions)
  if (versions.length > 0)
    await client.insert({ table: 'subscription_versions', values: versions, format: 'JSONEachRow' })
  return { payments: payments.length, subscriptions: subscriptions.length }
}

/** What one customer paid on one day, in one currency. */
export interface CustomerRevenueDay {
  projectId: string
  connectionId: string
  /** The gateway's customer id, hashed with the connection (see `customerHash`). */
  customer: string
  day: string
  currency: string
  /** Paid less refunded, in minor units, without the tax customers paid. */
  amount: number
}

/** Revenue per customer and day, for cost and margin per customer. */
export async function customerRevenueDays(
  client: ClickHouseClient,
  scope: MoneyScope,
  timeZone: string,
): Promise<CustomerRevenueDay[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, toString(connection_id) AS connection, customer,
        toString(toDate(at, {tz:String})) AS day, currency,
        sumIf(${NET_AMOUNT}, status IN ('paid', 'refunded')) - sum(${NET_REFUNDED}) AS revenue
      FROM payments FINAL
      WHERE ${IN_SCOPE} AND customer != ''
        AND at >= {from:DateTime64(3, 'UTC')} AND at < {to:DateTime64(3, 'UTC')}
      GROUP BY project, connection, customer, day, currency
      HAVING revenue != 0`,
    query_params: { ...scopeParams(scope), tz: timeZone },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    connection: string
    customer: string
    day: string
    currency: string
    revenue: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    connectionId: r.connection,
    customer: r.customer,
    day: r.day,
    currency: r.currency,
    amount: Number(r.revenue),
  }))
}

/** The organization's first payment day, in its time zone; null with none. */
export async function firstPaymentDay(
  client: ClickHouseClient,
  orgId: string,
  timeZone: string,
): Promise<string | null> {
  const result = await client.query({
    query: `
      SELECT toString(toDate(min(at), {tz:String})) AS day, count() AS n
      FROM payments
      WHERE org_id = {org:UUID}`,
    query_params: { org: orgId, tz: timeZone },
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ day: string; n: string }>()
  return row && Number(row.n) > 0 ? row.day : null
}
