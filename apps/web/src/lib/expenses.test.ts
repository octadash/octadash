import type { Expense } from '@octadash/db/expense-rules'
import { describe, expect, it } from 'vitest'
import { expenseLedger, expenseTouches, monthSpan, monthsBetween, shiftMonth } from './expenses'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'

const expense = (extra: Partial<Expense>): Expense => ({
  id: 'e1',
  orgId: 'o',
  description: 'Cloud',
  vendor: '',
  category: 'infra',
  tag: '',
  amount: 10000,
  currency: 'BRL',
  kind: 'recurring',
  boughtOn: '2026-10-01',
  firstPaymentOn: '2026-10-05',
  installments: 1,
  every: 'month',
  endsOn: null,
  owner: 'all',
  split: 'equal',
  shares: [],
  createdBy: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
})

const ctx = {
  basis: 'paid' as const,
  from: '2026-10-01',
  to: '2026-11-30',
  projects: [
    { id: A, month: '2026-09' },
    { id: B, month: '2026-11' },
  ],
  convert: (amount: number, currency: string) => (currency === 'BRL' ? amount : amount * 5),
}

describe('expenseLedger', () => {
  it('divides every product that existed in the month of the charge', () => {
    const rows = expenseLedger([expense({})], ctx)
    expect(rows.map((r) => [r.day, r.projectId, r.amount])).toEqual([
      ['2026-10-05', A, 10000],
      ['2026-11-05', A, 5000],
      ['2026-11-05', B, 5000],
    ])
  })
  it('converts each part after dividing and leaves ignored expenses out', () => {
    const rows = expenseLedger(
      [
        expense({ id: 'usd', kind: 'once', currency: 'USD', amount: 2990, owner: 'general' }),
        expense({ id: 'me', owner: 'ignore' }),
      ],
      ctx,
    )
    expect(rows).toEqual([
      expect.objectContaining({ expenseId: 'usd', projectId: null, amount: 14950 }),
    ])
  })
  it('weighs by revenue of the month', () => {
    const rows = expenseLedger(
      [expense({ kind: 'once', split: 'revenue', firstPaymentOn: '2026-11-10' })],
      {
        ...ctx,
        revenue: (id: string) => (id === A ? 900 : 100),
      },
    )
    expect(rows.map((r) => r.amount)).toEqual([9000, 1000])
  })
})

describe('expenseTouches', () => {
  it('finds the expenses of a product', () => {
    expect(expenseTouches(expense({ owner: 'general' }), [A])).toBe(false)
    expect(expenseTouches(expense({ owner: 'general' }), null)).toBe(true)
    expect(expenseTouches(expense({ owner: 'all' }), [A])).toBe(true)
    expect(
      expenseTouches(expense({ owner: 'product', shares: [{ projectId: B, percent: null }] }), [A]),
    ).toBe(false)
  })
})

describe('months', () => {
  it('walks months and spans them', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ])
    expect(monthSpan('2027-02')).toEqual({ from: '2027-02-01', to: '2027-02-28' })
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
  })
})
