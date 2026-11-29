import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import { splitOn } from './costs'

/**
 * Prices and free tiers of the costs apps report with `$cost` (see migration
 * 0040). Octadash never guesses them: the person, or their AI app through the
 * MCP server, says what a unit costs and what the provider gives free.
 */

export interface UsagePriceTerms {
  /** "2026-11-01": the first day of the period these terms start in. */
  validFrom: string
  /** What one unit costs in `currency`, for uses sent without an amount. */
  unitPrice: number | null
  currency: string
  /** Units free each period. */
  freeQuantity: number | null
  /** Credit in `currency` each period, spent after the free units. */
  freeAmount: number | null
  /** Day of the month a period starts, 1 to 28. */
  resetDay: number
  /** Percent of the free tier at which the "Free tier" alert warns. */
  warn: number
}

export interface UsagePrice {
  id: string
  orgId: string
  /** As apps name it in `$cost_provider`; compared without case. */
  provider: string
  /** As apps name it in `$cost_item`; empty: every item with no terms of its own. */
  item: string
  /** The provider account, to tell two accounts of one provider apart. */
  account: string
  /** Products that share the account and its free tier; empty: every product. */
  products: string[]
  /** Oldest first. */
  versions: UsagePriceTerms[]
}

export interface UsagePriceInput {
  provider: string
  item: string
  account: string
  products: string[]
  unitPrice: number | null
  currency: string
  freeQuantity: number | null
  freeAmount: number | null
  resetDay: number
  warn: number
}

export type UsagePriceProblem =
  | 'provider'
  | 'currency'
  | 'nothing'
  | 'resetDay'
  | 'warn'
  | 'number'
  | 'conflict'

const norm = (text: string) => text.trim().toLowerCase()

/** True when two sets of products overlap; empty is every product. */
const overlap = (a: string[], b: string[]) =>
  a.length === 0 || b.length === 0 || a.some((id) => b.includes(id))

/**
 * What is wrong with terms about to be saved, or null. Two terms for the same
 * provider and item cannot cover the same product: a use would not know
 * which free tier it spends.
 */
export function checkUsagePrice(
  input: UsagePriceInput,
  existing: UsagePrice[],
  id?: string,
): UsagePriceProblem | null {
  if (!input.provider.trim()) return 'provider'
  if (!/^[A-Z]{3}$/.test(input.currency)) return 'currency'
  for (const n of [input.unitPrice, input.freeQuantity, input.freeAmount])
    if (n !== null && (!Number.isFinite(n) || n < 0)) return 'number'
  if (input.unitPrice === null && input.freeQuantity === null && input.freeAmount === null)
    return 'nothing'
  if (!Number.isInteger(input.resetDay) || input.resetDay < 1 || input.resetDay > 28)
    return 'resetDay'
  if (!Number.isInteger(input.warn) || input.warn < 1 || input.warn > 100) return 'warn'
  const clash = existing.some(
    (p) =>
      p.id !== id &&
      norm(p.provider) === norm(input.provider) &&
      norm(p.item) === norm(input.item) &&
      overlap(p.products, input.products),
  )
  return clash ? 'conflict' : null
}

const numberOf = (value: string | null) => (value === null ? null : Number(value))

/** An organization's prices and free tiers with every version; orgId null: every organization's. */
export async function listUsagePrices(db: Db, orgId: string | null): Promise<UsagePrice[]> {
  let prices = db.selectFrom('usage_price').selectAll()
  let versions = db
    .selectFrom('usage_price_version')
    .select([
      'price_id',
      sql<string>`to_char(valid_from, 'YYYY-MM-DD')`.as('valid_from'),
      'unit_price',
      'currency',
      'free_quantity',
      'free_amount',
      'reset_day',
      'warn',
    ])
  if (orgId) {
    prices = prices.where('org_id', '=', orgId)
    versions = versions.where('org_id', '=', orgId)
  }
  const [rows, terms] = await Promise.all([
    prices.orderBy('provider').orderBy('item').orderBy('account').execute(),
    versions.orderBy('price_id').orderBy('valid_from').execute(),
  ])
  const byPrice = new Map<string, UsagePriceTerms[]>()
  for (const v of terms) {
    const list = byPrice.get(v.price_id) ?? []
    list.push({
      validFrom: v.valid_from,
      unitPrice: numberOf(v.unit_price),
      currency: v.currency,
      freeQuantity: numberOf(v.free_quantity),
      freeAmount: numberOf(v.free_amount),
      resetDay: v.reset_day,
      warn: v.warn,
    })
    byPrice.set(v.price_id, list)
  }
  return rows
    .map((r) => ({
      id: r.id,
      orgId: r.org_id,
      provider: r.provider,
      item: r.item,
      account: r.account,
      products: r.products ?? [],
      versions: byPrice.get(r.id) ?? [],
    }))
    .filter((p) => p.versions.length > 0)
}

/**
 * Creates terms, or changes the ones with `id`. The terms hold from the start
 * of the period `from` falls in (today by default): the current period is
 * counted again with them, closed periods keep what they had. A second change
 * in the same period replaces the first.
 */
export async function saveUsagePrice(
  db: Db,
  orgId: string,
  input: UsagePriceInput,
  options: { id?: string; from: string; userId?: string | null },
): Promise<string | null> {
  const validFrom = periodOf(options.from, input.resetDay).from
  return db.transaction().execute(async (trx) => {
    let id = options.id
    const base = {
      provider: input.provider.trim().slice(0, 100),
      item: input.item.trim().slice(0, 200),
      account: input.account.trim().slice(0, 80),
      products: [...new Set(input.products)],
      updated_at: new Date(),
    }
    if (id) {
      const updated = await trx
        .updateTable('usage_price')
        .set(base)
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .executeTakeFirst()
      if (!updated.numUpdatedRows) return null
    } else {
      id = uuidv7()
      await trx
        .insertInto('usage_price')
        .values({ id, org_id: orgId, created_by: options.userId ?? null, ...base })
        .execute()
    }
    const terms = {
      unit_price: input.unitPrice,
      currency: input.currency,
      free_quantity: input.freeQuantity,
      free_amount: input.freeAmount,
      reset_day: input.resetDay,
      warn: input.warn,
    }
    await trx
      .insertInto('usage_price_version')
      .values({ price_id: id, org_id: orgId, valid_from: validFrom, ...terms })
      .onConflict((oc) => oc.columns(['price_id', 'valid_from']).doUpdateSet(terms))
      .execute()
    return id
  })
}

/** Removes terms and their history: the uses count at the app's amounts again. */
export async function deleteUsagePrice(db: Db, orgId: string, id: string): Promise<boolean> {
  const deleted = await db
    .deleteFrom('usage_price')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(deleted.numDeletedRows) > 0
}

const pad = (n: number) => String(n).padStart(2, '0')

/** The period `day` falls in, for periods that start on `resetDay`: first and last day. */
export function periodOf(day: string, resetDay: number): { from: string; to: string } {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const r = Math.max(1, Math.min(28, Math.round(resetDay) || 1))
  let year = y
  let month = m
  if (d < r) {
    month -= 1
    if (month === 0) {
      month = 12
      year -= 1
    }
  }
  const from = `${year}-${pad(month)}-${pad(r)}`
  const next = new Date(Date.UTC(year, month, r) - 86_400_000)
  return { from, to: next.toISOString().slice(0, 10) }
}

/** The terms that hold on `day`. Days before the first version take the first one. */
export function termsOn(price: UsagePrice, day: string): UsagePriceTerms | undefined {
  return splitOn(price.versions, day)
}

/** The terms a product's use of one provider's item spends: its item's, or the provider's. */
export function priceFor(
  prices: UsagePrice[],
  projectId: string,
  provider: string,
  item: string,
): UsagePrice | undefined {
  const covers = (p: UsagePrice) =>
    norm(p.provider) === norm(provider) &&
    (p.products.length === 0 || p.products.includes(projectId))
  return (
    prices.find((p) => covers(p) && p.item !== '' && norm(p.item) === norm(item)) ??
    prices.find((p) => covers(p) && p.item === '')
  )
}

/** What the apps reported for one product, day, provider, item and currency. */
export interface UsageDayItem {
  projectId: string
  day: string
  provider: string
  item: string
  currency: string
  /** Units sent with an amount. */
  quantity: number
  /** Their amount, in major units of `currency`. */
  amount: number
  /** Units sent without an amount: the terms' unit price prices them. */
  unpriced: number
}

export interface PricedUsage extends UsageDayItem {
  priceId: string | null
  /** At list price, in minor units of the organization's currency. */
  list: number
  /** After the free tier: what the provider charges. */
  cost: number
  /** Units the free tier covered. */
  freeUnits: number
  /** Units with no amount and no unit price: counted, not priced. */
  noPrice: number
}

/** One price's period: how much of its free tier the products spent. */
export interface UsagePeriod {
  priceId: string
  from: string
  to: string
  terms: UsagePriceTerms
  /** Units used by every product of the account. */
  used: number
  /** Units the free tier covered. */
  freeUsed: number
  /** The credit, and what was spent of it, in minor units of the organization's currency. */
  credit: number
  creditUsed: number
  list: number
  cost: number
  /** Units each product used. */
  byProduct: Map<string, number>
}

/**
 * Converts an amount in major units of `currency` on `day` into minor units of
 * the organization's currency, or null when there is no rate.
 */
export type ConvertMajor = (amount: number, currency: string, day: string) => number | null

/**
 * Applies the prices and free tiers to what the apps reported. Free units go
 * to uses in the order of days, as the provider gives them (the first uses of
 * the period are free, whoever made them); one day shared by several products
 * is divided by their units. The credit then pays what the free units left,
 * the same way. Rows must start at the first day of each period they cover,
 * or the free tier looks unspent.
 */
export function priceUsage(
  rows: UsageDayItem[],
  prices: UsagePrice[],
  convert: ConvertMajor,
): { rows: PricedUsage[]; periods: UsagePeriod[] } {
  const out: PricedUsage[] = []
  const groups = new Map<string, { price: UsagePrice; rows: PricedUsage[] }>()
  for (const row of rows) {
    const price = priceFor(prices, row.projectId, row.provider, row.item)
    const terms = price ? termsOn(price, row.day) : undefined
    const own = row.amount === 0 ? 0 : (convert(row.amount, row.currency, row.day) ?? 0)
    const priced =
      terms?.unitPrice != null && row.unpriced > 0
        ? (convert(row.unpriced * terms.unitPrice, terms.currency, row.day) ?? 0)
        : 0
    const list = own + priced
    const r: PricedUsage = {
      ...row,
      priceId: price?.id ?? null,
      list,
      cost: list,
      freeUnits: 0,
      noPrice: terms?.unitPrice != null ? 0 : row.unpriced,
    }
    out.push(r)
    if (price) {
      const g = groups.get(price.id) ?? { price, rows: [] }
      g.rows.push(r)
      groups.set(price.id, g)
    }
  }

  const periods: UsagePeriod[] = []
  for (const { price, rows: list } of groups.values()) {
    list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    let period: UsagePeriod | null = null
    let freeLeft = 0
    let creditLeft = 0
    let i = 0
    while (i < list.length) {
      const day = (list[i] as PricedUsage).day
      const sameDay: PricedUsage[] = []
      while (i < list.length && (list[i] as PricedUsage).day === day)
        sameDay.push(list[i++] as PricedUsage)
      if (!period || day > period.to) {
        const first = termsOn(price, day) as UsagePriceTerms
        const span = periodOf(day, first.resetDay)
        const terms = termsOn(price, span.from) ?? first
        const credit = terms.freeAmount
          ? (convert(terms.freeAmount, terms.currency, span.from) ?? 0)
          : 0
        period = {
          priceId: price.id,
          from: span.from,
          to: span.to,
          terms,
          used: 0,
          freeUsed: 0,
          credit,
          creditUsed: 0,
          list: 0,
          cost: 0,
          byProduct: new Map(),
        }
        periods.push(period)
        freeLeft = terms.freeQuantity ?? 0
        creditLeft = credit
      }
      const units = (r: PricedUsage) => r.quantity + r.unpriced
      const dayUnits = sameDay.reduce((n, r) => n + units(r), 0)
      const free = Math.min(freeLeft, dayUnits)
      freeLeft -= free
      for (const r of sameDay) {
        const u = units(r)
        r.freeUnits = dayUnits > 0 ? (free * u) / dayUnits : 0
        r.cost = u > 0 ? r.list - (r.list * r.freeUnits) / u : r.list
        period.byProduct.set(r.projectId, (period.byProduct.get(r.projectId) ?? 0) + u)
      }
      const dayCost = sameDay.reduce((n, r) => n + r.cost, 0)
      if (creditLeft > 0 && dayCost > 0) {
        const paid = Math.min(creditLeft, dayCost)
        creditLeft -= paid
        period.creditUsed += paid
        for (const r of sameDay) r.cost -= (paid * r.cost) / dayCost
      }
      period.used += dayUnits
      period.freeUsed += free
      period.list += sameDay.reduce((n, r) => n + r.list, 0)
      period.cost += sameDay.reduce((n, r) => n + r.cost, 0)
    }
  }
  return { rows: out, periods }
}

/** The first day the rows must start from so every period that holds `from` is whole. */
export function usageFrom(prices: UsagePrice[], from: string): string {
  let first = from
  for (const p of prices) {
    const terms = termsOn(p, from)
    if (!terms) continue
    const start = periodOf(from, terms.resetDay).from
    if (start < first) first = start
  }
  return first
}

/**
 * How far a period is into its free tier, the larger of its units and its
 * credit: "near" from its warn percent, "over" once the units ran out or
 * the provider charges something.
 */
export function freeTierState(period: UsagePeriod): {
  percent: number | null
  state: 'near' | 'over' | null
} {
  const { terms } = period
  const parts: number[] = []
  if (terms.freeQuantity) parts.push((period.used / terms.freeQuantity) * 100)
  if (period.credit > 0) parts.push((period.creditUsed / period.credit) * 100)
  if (parts.length === 0) return { percent: null, state: null }
  const percent = Math.max(...parts)
  const over = period.cost > 0.0001 || percent > 100
  return {
    percent,
    state: over ? 'over' : percent >= terms.warn ? 'near' : null,
  }
}
