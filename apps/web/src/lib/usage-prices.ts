import type { UsagePrice, UsagePriceInput } from '@octadash/db'

/** A typed number, or null when the field is empty. Commas are decimal points. */
export function typedNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN
  if (typeof value !== 'string' || value.trim() === '') return null
  return Number(value.trim().replace(',', '.'))
}

/** The terms as the panel form or an MCP call gives them. */
export function usagePriceInputOf(raw: {
  provider: unknown
  item?: unknown
  account?: unknown
  products: string[]
  unitPrice?: unknown
  currency?: unknown
  freeQuantity?: unknown
  freeAmount?: unknown
  resetDay?: unknown
  warn?: unknown
}): UsagePriceInput {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const whole = (v: unknown, fallback: number) => {
    const n = typedNumber(v)
    return n === null ? fallback : n
  }
  return {
    provider: text(raw.provider),
    item: text(raw.item),
    account: text(raw.account),
    products: raw.products,
    unitPrice: typedNumber(raw.unitPrice),
    currency: (text(raw.currency) || 'USD').toUpperCase(),
    freeQuantity: typedNumber(raw.freeQuantity),
    freeAmount: typedNumber(raw.freeAmount),
    resetDay: whole(raw.resetDay, 1),
    warn: whole(raw.warn, 80),
  }
}

/** What the edit dialog starts from: the terms in force, as typed text. */
export interface UsagePriceFormValue {
  id: string
  provider: string
  item: string
  account: string
  products: string[]
  unitPrice: string
  currency: string
  freeQuantity: string
  freeAmount: string
  resetDay: number
  warn: number
}

export function usagePriceFormValue(price: UsagePrice, today: string): UsagePriceFormValue {
  const current =
    [...price.versions].reverse().find((v) => v.validFrom <= today) ?? price.versions[0]
  const typed = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n))
  return {
    id: price.id,
    provider: price.provider,
    item: price.item,
    account: price.account,
    products: price.products,
    unitPrice: typed(current?.unitPrice),
    currency: current?.currency ?? 'USD',
    freeQuantity: typed(current?.freeQuantity),
    freeAmount: typed(current?.freeAmount),
    resetDay: current?.resetDay ?? 1,
    warn: current?.warn ?? 80,
  }
}
