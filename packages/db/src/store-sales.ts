import { createHash } from 'node:crypto'
import type { ClickHouseClient } from '@clickhouse/client'
import { listProjectAreas, setProjectArea } from './areas'
import { toClickHouseTime } from './clickhouse/events'
import { insertPayments, type PaymentRow } from './clickhouse/money'
import type { Db } from './client'
import {
  convertMinor,
  currencyDigits,
  type FxRates,
  fxRates,
  listConnectionProjects,
  removeConnectionProject,
  setConnectionProject,
} from './money'
import type { IapBy } from './stores'

/**
 * The App Store's sales as payments, for Money and Result.
 *
 * Two reports of Apple's say what sold:
 * - Summary Sales Report (`salesReports`, needs a vendor number): every
 *   sale, bought on any device, in the buyer's currency. Apple retires it
 *   during 2027.
 * - App Store Purchases (Analytics Reports): leaves out Apple Watch and only
 *   has US dollars, but needs nothing more than the key.
 * A day comes from the first once it was read there, else from the second,
 * never from both.
 *
 * Neither has one row per purchase: a row says "3 units at 9.99 in the US".
 * Each unit becomes a payment, so counts and the average ticket are right.
 * Payments are made again from the kept rows (`store_rows`) whenever
 * something they depend on changes, and only what differs is written.
 */

/** The gateway name App Store payments carry. */
export const APP_STORE_GATEWAY = 'app-store-connect'
/** The report name the sales report's rows are kept under. */
export const SALES_REPORT = 'Sales Summary'
/** Matches Apple's purchases reports by name, "App Store Purchases Standard" or "Detailed". */
export const PURCHASES_REPORT = '%purchases%'

/** A row with more units than this keeps the rest together in one last payment. */
const UNITS_CAP = 1000

export interface SaleRow {
  source: 'sales' | 'analytics'
  /** "2026-12-21". */
  day: string
  dims: Record<string, string>
  metrics: Record<string, number>
}

export interface SaleApp {
  id: string
  name: string
  iapBy: IapBy
}

export type StoreSale = Omit<
  PaymentRow,
  'org_id' | 'project_id' | 'connection_id' | 'gateway' | 'updated_at'
>

/** Columns by name in any case: Apple has changed capitals before. */
function reader(row: SaleRow) {
  const all = new Map<string, string | number>()
  for (const [k, v] of Object.entries(row.dims)) all.set(k.toLowerCase(), v)
  for (const [k, v] of Object.entries(row.metrics)) all.set(k.toLowerCase(), v)
  return {
    text: (name: string) => String(all.get(name) ?? '').trim(),
    number: (name: string) => {
      const n = Number(String(all.get(name) ?? '').replace(/,/g, ''))
      return Number.isFinite(n) ? n : 0
    },
  }
}

const minor = (value: number, currency: string) =>
  Math.round(Number((value * 10 ** currencyDigits(currency)).toFixed(4)))

/** One line of a report as sales or refunds, in minor units. */
interface Line {
  day: string
  source: SaleRow['source']
  /** The app, or the in-app purchase. */
  item: string
  title: string
  country: string
  currency: string
  method: string
  refund: boolean
  /** A refund of part of the price: no unit comes back. */
  partial: boolean
  units: number
  /** What the buyer paid for all the units, and what Apple kept (null: no exchange rate). */
  amount: number
  fee: number | null
}

/** Redownloads, updates and restores: never a sale, even if a price shows up. */
const NOT_A_SALE = /^(3|7|F7|IA3)/i
const IN_APP = /^(IA|FI)/i

function readLine(row: SaleRow, app: SaleApp, rates: FxRates): Line | null {
  const { text, number } = reader(row)
  if (row.source === 'analytics') {
    const inApp = /in-app/i.test(text('purchase type'))
    if (inApp && app.iapBy !== 'apple') return null
    const sales = number('sales in usd')
    const units = number('purchases')
    if (sales === 0) return null
    const amount = Math.abs(minor(sales, 'USD'))
    const territory = text('territory')
    return {
      day: row.day,
      source: row.source,
      item: text('content apple identifier') || (inApp ? text('content name') : app.id) || app.id,
      title: text('content name') || app.name,
      country: /^[A-Z]{2}$/.test(territory) ? territory : '',
      currency: 'USD',
      method: /desktop|mac/i.test(text('device')) ? 'mac_app_store' : 'app_store',
      refund: sales < 0,
      partial: sales < 0 && units === 0,
      units: Math.max(1, Math.abs(Math.round(units))),
      amount,
      fee: Math.max(0, amount - Math.abs(minor(number('proceeds in usd'), 'USD'))),
    }
  }
  const type = text('product type identifier')
  if (NOT_A_SALE.test(type)) return null
  const inApp = IN_APP.test(type) || text('parent identifier') !== ''
  if (inApp && app.iapBy !== 'apple') return null
  const price = number('customer price')
  const units = number('units')
  if (price === 0) return null
  const currency = text('customer currency').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) return null
  const count = Math.max(1, Math.abs(Math.round(units)))
  const amount = Math.abs(minor(price, currency)) * count
  const paidIn = text('currency of proceeds').toUpperCase()
  // Per unit in the report. Kept exact until the end, so a conversion never loses a cent per unit.
  const proceeds = Math.abs(number('developer proceeds')) * count
  const kept = /^[A-Z]{3}$/.test(paidIn)
    ? convertMinor(minor(proceeds, paidIn), paidIn, currency, row.day, rates)
    : null
  const country = text('country code').toUpperCase()
  return {
    day: row.day,
    source: row.source,
    item: text('apple identifier') || app.id,
    title: text('title') || app.name,
    country: /^[A-Z]{2}$/.test(country) ? country : '',
    currency,
    method: /desktop|mac/i.test(text('device')) || /^F/i.test(type) ? 'mac_app_store' : 'app_store',
    refund: units < 0 || price < 0,
    partial: units === 0,
    units: count,
    amount,
    fee: kept === null ? null : Math.max(0, amount - kept),
  }
}

/** Splits a total in `n` whole parts that add up to it exactly. */
function split(total: number, n: number): number[] {
  const base = Math.trunc(total / n)
  const extra = total - base * n
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0))
}

/**
 * The rows of the report each day comes from: the sales report once every
 * vendor number that lists the app was read for that day, else Analytics.
 * `readBy`: the days read, one set per vendor number whose reports list the
 * app (they list every download). None listing it means the app sells under
 * a number Octadash does not have, so Analytics is all there is.
 */
export function chooseDays(rows: SaleRow[], readBy: ReadonlySet<string>[]): SaleRow[] {
  const covered = (day: string) => readBy.length > 0 && readBy.every((days) => days.has(day))
  return rows.filter((r) => (r.source === 'sales') === covered(r.day))
}

/**
 * One app's rows as payments. A refund marks the latest sale before it of
 * the same thing (same price, currency and country when there is one). A
 * refund of a sale from before the history Apple keeps is a payment that came
 * and went, so it does not take from what is counted.
 */
export function salePayments(rows: SaleRow[], app: SaleApp, rates: FxRates): StoreSale[] {
  const lines = rows
    .flatMap((r) => readLine(r, app, rates) ?? [])
    .sort((a, b) => a.day.localeCompare(b.day) || Number(a.refund) - Number(b.refund))
  type Sale = StoreSale & { item: string; source: string; day: string }
  const sales: Sale[] = []
  const open = new Map<string, Sale[]>()
  const seen = new Map<string, number>()
  const add = (line: Line, amount: number, fee: number | null, kind: 'sale' | 'refund') => {
    const what = [
      kind,
      line.source,
      line.item,
      line.country,
      line.currency,
      line.method,
      amount,
    ].join('|')
    const base = `${app.id}:${line.day}:${createHash('sha256').update(what).digest('hex').slice(0, 12)}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    const sale: Sale = {
      id: `${base}:${n}`,
      status: kind === 'sale' ? 'paid' : 'refunded',
      amount,
      refunded: kind === 'sale' ? 0 : amount,
      fee: kind === 'sale' ? fee : 0,
      tax: null,
      currency: line.currency,
      method: line.method,
      customer: '',
      subscription_id: '',
      // The report has a day and no hour: noon keeps it on that day in every time zone.
      at: `${line.day} 12:00:00.000`,
      failure: '',
      dispute: '',
      plan: line.title,
      country: line.country,
      item: line.item,
      source: line.source,
      day: line.day,
    }
    sales.push(sale)
    if (kind === 'sale') {
      const list = open.get(line.item)
      if (list) list.push(sale)
      else open.set(line.item, [sale])
    }
  }

  for (const line of lines) {
    const parts = Math.min(line.units, UNITS_CAP + 1)
    const amounts =
      line.units <= UNITS_CAP
        ? split(line.amount, line.units)
        : (() => {
            const each = Math.trunc(line.amount / line.units)
            return [
              ...Array.from({ length: UNITS_CAP }, () => each),
              line.amount - each * UNITS_CAP,
            ]
          })()
    if (!line.refund) {
      let feeLeft = line.fee
      let amountLeft = line.amount
      for (let i = 0; i < parts; i++) {
        const amount = amounts[i] as number
        // Each payment's share of what Apple kept; the last one takes what is left.
        const fee =
          feeLeft === null ? null : amountLeft > 0 ? Math.round((feeLeft * amount) / amountLeft) : 0
        if (feeLeft !== null && fee !== null) feeLeft -= fee
        amountLeft -= amount
        add(line, amount, fee, 'sale')
      }
      continue
    }
    const candidates = open.get(line.item) ?? []
    for (const amount of amounts) {
      const same = (s: Sale) => s.currency === line.currency && s.country === line.country
      const last = (test: (s: Sale) => boolean) => {
        for (let i = candidates.length - 1; i >= 0; i--)
          if (test(candidates[i] as Sale)) return candidates[i] as Sale
        return undefined
      }
      const match =
        last((s) => same(s) && s.amount - s.refunded === amount) ??
        last((s) => same(s) && s.amount - s.refunded > amount) ??
        // Sold on a day read from the other report, in another currency: the whole sale came back.
        (line.partial ? undefined : last((s) => s.source !== line.source))
      if (!match) {
        add(line, amount, 0, 'refund')
        continue
      }
      const before = match.amount - match.refunded
      const back = same(match) ? Math.min(amount, before) : before
      match.refunded += back
      if (match.refunded >= match.amount) match.status = 'refunded'
      // Apple gives its part back with a refund.
      if (match.fee !== null && before > 0)
        match.fee = Math.round((match.fee * (before - back)) / before)
      if (match.refunded >= match.amount) candidates.splice(candidates.indexOf(match), 1)
    }
  }
  return sales.map(({ item: _item, source: _source, day: _day, ...sale }) => sale)
}

/**
 * The rows that count of one app: of each vendor's day, the last time it was
 * read; of the purchases report, the newest delivery of each day (the
 * Standard one when there are both, it has no extra privacy cuts).
 */
async function saleRows(
  client: ClickHouseClient,
  scope: { orgId: string; connectionId: string; app: { id: string; sku: string } },
  vendors: string[],
): Promise<{ rows: SaleRow[]; listing: string[] }> {
  const mine = `org_id = {org:UUID} AND connection_id = {connection:UUID}`
  const params = {
    org: scope.orgId,
    connection: scope.connectionId,
    app: scope.app.id,
    sku: scope.app.sku,
    report: SALES_REPORT,
    vendors,
  }
  const ofApp = `${mine} AND report = {report:String}
    AND splitByChar(':', instance)[1] IN {vendors:Array(String)}
    AND (dims['Apple Identifier'] = {app:String}
      OR ({sku:String} != '' AND dims['Parent Identifier'] = {sku:String}))`
  const listing =
    vendors.length === 0
      ? []
      : (
          await (
            await client.query({
              query: `SELECT DISTINCT splitByChar(':', instance)[1] AS vendor FROM store_rows WHERE ${ofApp}`,
              query_params: params,
              format: 'JSONEachRow',
            })
          ).json<{ vendor: string }>()
        ).map((r) => r.vendor)
  const sold =
    listing.length > 0
      ? await (
          await client.query({
            // Most rows are free downloads and updates: only those with a price are read.
            query: `
              SELECT 'sales' AS source, toString(date) AS day, dims, metrics
              FROM store_rows FINAL
              WHERE ${ofApp}
                AND mapExists((k, v) -> lower(k) = 'customer price' AND v != 0, metrics)
                AND instance IN (
                  SELECT argMax(instance, (processing_date, instance))
                  FROM store_rows
                  WHERE ${mine} AND report = {report:String}
                    AND splitByChar(':', instance)[1] IN {vendors:Array(String)}
                  GROUP BY splitByChar(':', instance)[1], splitByChar(':', instance)[2]
                )
              ORDER BY date, instance, row`,
            query_params: params,
            format: 'JSONEachRow',
          })
        ).json<SaleRow>()
      : []
  const names = await (
    await client.query({
      query: `
        SELECT DISTINCT report FROM store_rows
        WHERE ${mine} AND app_id = {app:String} AND report ILIKE {like:String}`,
      query_params: { ...params, like: PURCHASES_REPORT },
      format: 'JSONEachRow',
    })
  ).json<{ report: string }>()
  const purchases =
    names.find((n) => /standard$/i.test(n.report))?.report ??
    names.find((n) => !/detailed$/i.test(n.report))?.report ??
    names[0]?.report
  const analytics = purchases
    ? await (
        await client.query({
          query: `
            SELECT 'analytics' AS source, toString(date) AS day, dims, metrics
            FROM store_rows FINAL
            WHERE ${mine} AND app_id = {app:String} AND report = {purchases:String}
              AND (date, instance) IN (
                SELECT date, argMax(instance, (processing_date, instance))
                FROM store_rows
                WHERE ${mine} AND app_id = {app:String} AND report = {purchases:String}
                GROUP BY date
              )
            ORDER BY date, instance, row`,
          query_params: { ...params, purchases },
          format: 'JSONEachRow',
        })
      ).json<SaleRow>()
    : []
  return { rows: [...sold, ...analytics], listing }
}

/** The apps the sales reports of an account list; one missing sells under another vendor number. */
export async function appsInSales(
  client: ClickHouseClient,
  orgId: string,
  connectionId: string,
): Promise<Set<string>> {
  const result = await client.query({
    query: `
      SELECT DISTINCT app_id AS app FROM store_rows
      WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}
        AND report = {report:String} AND app_id != ''`,
    query_params: { org: orgId, connection: connectionId, report: SALES_REPORT },
    format: 'JSONEachRow',
  })
  return new Set((await result.json<{ app: string }>()).map((r) => r.app))
}

const COMPARED = [
  'project_id',
  'status',
  'amount',
  'refunded',
  'fee',
  'currency',
  'method',
  'at',
  'plan',
  'country',
] as const

export interface SalesApp extends SaleApp {
  sku: string
  /** null: no one's, or counted by another account, so its payments go. */
  projectId: string | null
}

/**
 * Makes an app's payments again from its kept rows and writes the
 * difference. Returns how many payments it has now.
 */
export async function reconcileStoreSales(
  db: Db,
  client: ClickHouseClient,
  scope: { orgId: string; connectionId: string },
  app: SalesApp,
  /** The account's vendor numbers and the days read of each. */
  vendors: ReadonlyMap<string, ReadonlySet<string>>,
  now: Date,
): Promise<number> {
  let sales: StoreSale[] = []
  if (app.projectId) {
    const kept = await saleRows(client, { ...scope, app }, [...vendors.keys()])
    const rows = chooseDays(
      kept.rows,
      kept.listing.map((v) => vendors.get(v) ?? new Set<string>()),
    )
    const days = rows.map((r) => r.day).sort()
    const rates =
      days.length > 0
        ? await fxRates(db, days[0] as string, days.at(-1) as string)
        : (new Map() as FxRates)
    sales = salePayments(rows, app, rates)
  }
  const result = await client.query({
    query: `
      SELECT id, toString(project_id) AS project_id, status, amount, refunded, fee, currency,
        method, toString(at) AS at, plan, country
      FROM payments FINAL
      WHERE org_id = {org:UUID} AND connection_id = {connection:UUID}
        AND startsWith(id, {prefix:String})`,
    query_params: { org: scope.orgId, connection: scope.connectionId, prefix: `${app.id}:` },
    format: 'JSONEachRow',
  })
  const had = new Map(
    (await result.json<Record<string, unknown> & { id: string }>()).map((r) => [r.id, r]),
  )
  const said = (value: unknown) => (value === null || value === undefined ? '' : String(value))
  const changed: PaymentRow[] = []
  for (const sale of sales) {
    const row: PaymentRow = {
      ...sale,
      org_id: scope.orgId,
      project_id: app.projectId as string,
      connection_id: scope.connectionId,
      gateway: APP_STORE_GATEWAY,
      updated_at: toClickHouseTime(now),
    }
    const old = had.get(sale.id)
    had.delete(sale.id)
    if (!old || COMPARED.some((key) => said(old[key]) !== said(row[key]))) changed.push(row)
  }
  for (let i = 0; i < changed.length; i += 5000)
    await insertPayments(client, changed.slice(i, i + 5000))
  const gone = [...had.keys()]
  for (let i = 0; i < gone.length; i += 5000)
    await client.command({
      query: `ALTER TABLE payments DELETE
        WHERE org_id = {org:UUID} AND connection_id = {connection:UUID} AND id IN {ids:Array(String)}`,
      query_params: {
        org: scope.orgId,
        connection: scope.connectionId,
        ids: gone.slice(i, i + 5000),
      },
      clickhouse_settings: { mutations_sync: '1' },
    })
  return sales.length
}

/**
 * The products an App Store account brings money to, kept as any payment
 * account keeps them, so Money knows where a product's revenue comes from.
 * `selling`: the apps with payments, by product. A product stays while it
 * has an app of the account, and leaves with its last one.
 */
export async function linkStoreSales(
  db: Db,
  scope: { orgId: string; connectionId: string },
  selling: Map<string, string[]>,
  owners: ReadonlySet<string>,
) {
  const all = await listConnectionProjects(db, scope.orgId)
  const mine = all.filter((l) => l.connectionId === scope.connectionId)
  for (const [projectId, apps] of selling) {
    const values = [...apps].sort()
    const now = mine.find((l) => l.projectId === projectId)
    if (now && now.rule.mode === 'apps' && now.rule.values.join() === values.join()) continue
    await setConnectionProject(db, scope.orgId, scope.connectionId, projectId, {
      mode: 'apps',
      values,
    })
    if (now) continue
    const areas = await listProjectAreas(db, scope.orgId, projectId)
    // "Not used here" is the person's word: it stays.
    if (!areas.has('money')) await setProjectArea(db, scope.orgId, projectId, 'money', 'set_up')
  }
  for (const link of mine) {
    if (selling.has(link.projectId) || owners.has(link.projectId)) continue
    await removeConnectionProject(db, scope.orgId, scope.connectionId, link.projectId)
    const others = all.some(
      (l) => l.projectId === link.projectId && l.connectionId !== scope.connectionId,
    )
    const areas = await listProjectAreas(db, scope.orgId, link.projectId)
    if (!others && areas.get('money') === 'set_up')
      await setProjectArea(db, scope.orgId, link.projectId, 'money', null)
  }
}
