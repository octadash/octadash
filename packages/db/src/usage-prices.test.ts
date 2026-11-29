import { describe, expect, it } from 'vitest'
import {
  checkUsagePrice,
  freeTierState,
  periodOf,
  priceFor,
  priceUsage,
  type UsageDayItem,
  type UsagePrice,
  type UsagePriceInput,
  usageFrom,
} from './usage-prices'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'

const terms = {
  validFrom: '2026-11-01',
  unitPrice: 0.007,
  currency: 'USD',
  freeQuantity: 10,
  freeAmount: null,
  resetDay: 1,
  warn: 80,
}
const maps = (extra: Partial<UsagePrice> = {}): UsagePrice => ({
  id: 'p1',
  orgId: 'o',
  provider: 'Google Maps',
  item: 'Dynamic Maps',
  account: '',
  products: [A, B],
  versions: [terms],
  ...extra,
})
const use = (extra: Partial<UsageDayItem>): UsageDayItem => ({
  projectId: A,
  day: '2026-11-02',
  provider: 'Google Maps',
  item: 'Dynamic Maps',
  currency: 'USD',
  quantity: 0,
  amount: 0,
  unpriced: 0,
  ...extra,
})
// Minor units of USD: cents, exact.
const toCents = (amount: number) => amount * 100

describe('periodOf', () => {
  it('starts on the reset day, in this month or the last', () => {
    expect(periodOf('2026-11-29', 1)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(periodOf('2026-11-10', 15)).toEqual({ from: '2026-10-15', to: '2026-11-14' })
    expect(periodOf('2026-01-03', 5)).toEqual({ from: '2025-12-05', to: '2026-01-04' })
    expect(periodOf('2026-02-20', 1)).toEqual({ from: '2026-02-01', to: '2026-02-28' })
  })
})

describe('priceFor', () => {
  it('takes the item before the provider, and only for its products', () => {
    const wide = maps({ id: 'p2', item: '', products: [] })
    expect(priceFor([wide, maps()], A, 'google maps', 'dynamic maps')?.id).toBe('p1')
    expect(priceFor([wide, maps()], A, 'Google Maps', 'Geocoding')?.id).toBe('p2')
    expect(priceFor([maps()], C, 'Google Maps', 'Dynamic Maps')).toBeUndefined()
  })
})

describe('priceUsage', () => {
  it('gives the first units of the period free, to whoever used them, then charges the rest', () => {
    const { rows, periods } = priceUsage(
      [
        use({ day: '2026-11-02', unpriced: 6 }),
        use({ day: '2026-11-03', projectId: B, unpriced: 6 }),
        use({ day: '2026-11-04', unpriced: 2 }),
      ],
      [maps()],
      toCents,
    )
    expect(rows.map((r) => [r.freeUnits, r.list, r.cost])).toEqual([
      [6, 4.2, 0],
      [4, 4.2, expect.closeTo(1.4, 9)],
      [0, expect.closeTo(1.4, 9), expect.closeTo(1.4, 9)],
    ])
    expect(periods).toHaveLength(1)
    expect(periods[0]).toMatchObject({ from: '2026-11-01', used: 14, freeUsed: 10 })
    expect(freeTierState(periods[0] as never).state).toBe('over')
  })

  it('divides a shared day by units, and keeps the amount the app sent', () => {
    const { rows } = priceUsage(
      [use({ quantity: 6, amount: 0.06 }), use({ projectId: B, unpriced: 6 })],
      [maps()],
      toCents,
    )
    // 12 units, 10 free: each product gets 5 free.
    expect(rows[0]).toMatchObject({ list: 6, freeUnits: 5 })
    expect(rows[0]?.cost).toBeCloseTo(1, 9)
    expect(rows[1]?.cost).toBeCloseTo(0.7, 9)
  })

  it('starts a new free tier each period, and spends the credit after the free units', () => {
    const credit = maps({ versions: [{ ...terms, freeQuantity: 2, freeAmount: 0.01 }] })
    const { rows, periods } = priceUsage(
      [use({ day: '2026-10-31', unpriced: 4 }), use({ day: '2026-11-01', unpriced: 4 })],
      [credit],
      toCents,
    )
    // 2 free units, then 1 cent of credit, then 0.4 cents charged.
    expect(rows[0]?.cost).toBeCloseTo(0.4, 9)
    expect(rows[1]?.cost).toBeCloseTo(0.4, 9)
    expect(periods.map((p) => p.from)).toEqual(['2026-10-01', '2026-11-01'])
    expect(periods[1]).toMatchObject({ credit: 1, creditUsed: 1 })
  })

  it('counts units with no amount and no price, and leaves other providers as sent', () => {
    const noPrice = maps({ versions: [{ ...terms, unitPrice: null }] })
    const { rows } = priceUsage(
      [use({ unpriced: 3 }), use({ provider: 'Twilio', item: 'SMS', quantity: 1, amount: 0.05 })],
      [noPrice],
      toCents,
    )
    expect(rows[0]).toMatchObject({ list: 0, cost: 0, noPrice: 3, freeUnits: 3 })
    expect(rows[1]).toMatchObject({ priceId: null, list: 5, cost: 5 })
  })

  it('keeps closed periods on the terms they had', () => {
    const changed = maps({
      versions: [terms, { ...terms, validFrom: '2026-12-01', unitPrice: 0.01, freeQuantity: 0 }],
    })
    const { rows } = priceUsage(
      [use({ day: '2026-11-20', unpriced: 11 }), use({ day: '2026-12-02', unpriced: 1 })],
      [changed],
      toCents,
    )
    expect(rows[0]?.cost).toBeCloseTo(0.7, 9)
    expect(rows[1]?.cost).toBeCloseTo(1, 9)
  })
})

describe('usageFrom', () => {
  it('reaches back to the start of the period', () => {
    expect(usageFrom([maps({ versions: [{ ...terms, resetDay: 15 }] })], '2026-11-03')).toBe(
      '2026-10-15',
    )
    expect(usageFrom([], '2026-11-03')).toBe('2026-11-03')
  })
})

describe('checkUsagePrice', () => {
  const input: UsagePriceInput = {
    provider: 'Google Maps',
    item: 'Dynamic Maps',
    account: '',
    products: [C],
    unitPrice: 0.007,
    currency: 'USD',
    freeQuantity: 10000,
    freeAmount: null,
    resetDay: 1,
    warn: 80,
  }
  it('asks for something to apply, and refuses two terms for one product', () => {
    expect(checkUsagePrice(input, [maps()])).toBeNull()
    expect(checkUsagePrice({ ...input, unitPrice: null, freeQuantity: null }, [])).toBe('nothing')
    expect(checkUsagePrice({ ...input, products: [B] }, [maps()])).toBe('conflict')
    expect(checkUsagePrice({ ...input, products: [] }, [maps()])).toBe('conflict')
    expect(checkUsagePrice({ ...input, products: [B] }, [maps()], 'p1')).toBeNull()
    expect(checkUsagePrice({ ...input, resetDay: 31 }, [])).toBe('resetDay')
    expect(checkUsagePrice({ ...input, currency: 'usd' }, [])).toBe('currency')
  })
})
