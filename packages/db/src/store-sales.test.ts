import { describe, expect, it } from 'vitest'
import type { FxRates } from './money'
import { chooseDays, type SaleApp, type SaleRow, salePayments } from './store-sales'

const app: SaleApp = { id: '123', name: 'Paid App', iapBy: 'apple' }
const rates: FxRates = new Map([['2026-12-01', new Map([['BRL', 5]])]])

const sold = (
  day: string,
  units: number,
  price: number,
  extra: { dims?: Record<string, string>; proceeds?: number } = {},
): SaleRow => ({
  source: 'sales',
  day,
  dims: {
    Title: 'Paid App',
    'Product Type Identifier': '1',
    'Customer Currency': 'USD',
    'Country Code': 'US',
    'Currency of Proceeds': 'USD',
    'Apple Identifier': '123',
    'Parent Identifier': '',
    Device: 'iPhone',
    ...extra.dims,
  },
  metrics: { Units: units, 'Customer Price': price, 'Developer Proceeds': extra.proceeds ?? 4.2 },
})
const analytics = (
  day: string,
  purchases: number,
  sales: number,
  proceeds: number,
  dims: Record<string, string> = {},
): SaleRow => ({
  source: 'analytics',
  day,
  dims: {
    'Purchase Type': 'App purchase',
    'Content Name': 'Paid App',
    'Content Apple Identifier': '123',
    Territory: 'US',
    Device: 'iPhone',
    ...dims,
  },
  metrics: { Purchases: purchases, 'Sales in USD': sales, 'Proceeds in USD': proceeds },
})
const inApp = {
  'Product Type Identifier': 'IA1',
  'Apple Identifier': '999',
  'Parent Identifier': 'SKU1',
  Title: 'Gold',
}
const brief = (rows: SaleRow[], of = app) =>
  salePayments(rows, of, rates).map((p) => [p.status, p.amount, p.refunded, p.fee, p.currency])

describe('App Store sales as payments', () => {
  it('makes one payment per unit, on its day, with what Apple kept', () => {
    const payments = salePayments([sold('2026-12-21', 2, 5.99)], app, rates)
    expect(payments).toHaveLength(2)
    expect(payments[0]).toMatchObject({
      status: 'paid',
      amount: 599,
      refunded: 0,
      fee: 179,
      currency: 'USD',
      method: 'app_store',
      country: 'US',
      plan: 'Paid App',
      at: '2026-12-21 12:00:00.000',
    })
    expect(new Set(payments.map((p) => p.id)).size).toBe(2)
  })

  it('gives the same ids when made again', () => {
    const rows = [sold('2026-12-21', 2, 5.99), sold('2026-12-22', 1, 5.99)]
    const ids = (r: SaleRow[]) => salePayments(r, app, rates).map((p) => p.id)
    expect(ids(rows)).toEqual(ids(rows))
    expect(ids(rows).slice(0, 2)).toEqual(ids(rows.slice(0, 1)))
  })

  it('leaves out free downloads, updates and redownloads', () => {
    const type = (t: string) => ({ dims: { 'Product Type Identifier': t } })
    expect(
      brief([
        sold('2026-12-21', 9, 0),
        sold('2026-12-21', 1, 5.99, type('7')),
        sold('2026-12-21', 1, 5.99, type('3F')),
      ]),
    ).toEqual([])
  })

  it('converts what Apple pays when it is in another currency', () => {
    const br = { 'Customer Currency': 'BRL', 'Country Code': 'BR' }
    expect(brief([sold('2026-12-21', 1, 29.9, { dims: br, proceeds: 4 })])).toEqual([
      ['paid', 2990, 0, 990, 'BRL'],
    ])
    const none = { 'Customer Currency': 'CLP', 'Country Code': 'CL' }
    // No rate: the price counts, the fee is not known. Pesos have no cents.
    expect(brief([sold('2026-12-21', 1, 4990, { dims: none, proceeds: 4 })])).toEqual([
      ['paid', 4990, 0, null, 'CLP'],
    ])
  })

  it('marks the sale a refund is about, whole or in part', () => {
    expect(brief([sold('2026-12-20', 1, 5.99), sold('2026-12-23', -1, -5.99)])).toEqual([
      ['refunded', 599, 599, 0, 'USD'],
    ])
    expect(brief([sold('2026-12-20', 1, 6), sold('2026-12-23', 0, -3, { proceeds: 2.1 })])).toEqual(
      [['paid', 600, 300, 90, 'USD']],
    )
  })

  it('keeps a refund of a sale it never saw out of the totals', () => {
    expect(brief([sold('2026-12-23', -1, -5.99)])).toEqual([['refunded', 599, 599, 0, 'USD']])
  })

  it('counts in-app purchases only when RevenueCat does not', () => {
    const rows = [
      sold('2026-12-21', 1, 5.99),
      sold('2026-12-21', 1, 2.99, { dims: inApp, proceeds: 2 }),
    ]
    expect(brief(rows)).toHaveLength(2)
    for (const iapBy of ['revenuecat', 'unknown'] as const)
      expect(brief(rows, { ...app, iapBy })).toEqual([['paid', 599, 0, 179, 'USD']])
    const purchases = [analytics('2026-12-21', 1, 2.99, 2, { 'Purchase Type': 'In-app purchases' })]
    expect(brief(purchases, { ...app, iapBy: 'revenuecat' })).toEqual([])
  })

  it('splits a total in dollars without losing a cent', () => {
    const payments = salePayments([analytics('2026-12-21', 3, 10, 7)], app, rates)
    expect(payments.map((p) => p.amount)).toEqual([334, 333, 333])
    expect(payments.reduce((n, p) => n + (p.fee ?? 0), 0)).toBe(300)
  })

  it('finds a sale read from the other report for a refund', () => {
    const br = { 'Customer Currency': 'BRL', 'Country Code': 'BR' }
    expect(
      brief([
        analytics('2026-12-01', 1, 5.98, 4.2, { Territory: 'BR' }),
        sold('2026-12-21', -1, -29.9, { dims: br }),
      ]),
    ).toEqual([['refunded', 598, 598, 0, 'USD']])
  })

  it('keeps the total of a day with thousands of units', () => {
    const payments = salePayments([sold('2026-12-21', 2500, 0.99, { proceeds: 0.7 })], app, rates)
    expect(payments).toHaveLength(1001)
    expect(payments.reduce((n, p) => n + p.amount, 0)).toBe(247_500)
    expect(payments.reduce((n, p) => n + (p.fee ?? 0), 0)).toBe(72_500)
  })

  it('takes each day from one report only', () => {
    const rows = [
      sold('2026-12-21', 1, 5.99),
      analytics('2026-12-21', 1, 5.99, 4.2),
      analytics('2026-12-22', 1, 5.99, 4.2),
    ]
    const picked = (...readBy: string[][]) =>
      chooseDays(
        rows,
        readBy.map((days) => new Set(days)),
      ).map((r) => `${r.source} ${r.day}`)
    expect(picked(['2026-12-21'])).toEqual(['sales 2026-12-21', 'analytics 2026-12-22'])
    expect(picked([])).toEqual(['analytics 2026-12-21', 'analytics 2026-12-22'])
    // Two numbers list the app and one was not read for that day yet.
    expect(picked(['2026-12-21', '2026-12-22'], ['2026-12-22'])).toEqual(['analytics 2026-12-21'])
    // The app sells under a vendor number that is not here.
    expect(picked()).toEqual(['analytics 2026-12-21', 'analytics 2026-12-22'])
  })
})
