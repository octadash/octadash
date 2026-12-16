import type { Expense } from '@octadash/db/expense-rules'
import { describe, expect, it } from 'vitest'
import {
  expenseLedger,
  expenseTouches,
  likelyDuplicate,
  monthSpan,
  monthsBetween,
  shiftMonth,
} from './expenses'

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
  coversMonths: null,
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
  it('spreads an annual plan over its months of use and divides each month', () => {
    const plan = expense({ kind: 'once', amount: 120000, coversMonths: 12, boughtOn: '2026-10-20' })
    const rows = expenseLedger([plan], { ...ctx, basis: 'use' })
    expect(rows.map((r) => [r.day, r.projectId, r.amount])).toEqual([
      ['2026-10-20', A, 10000],
      ['2026-11-20', A, 5000],
      ['2026-11-20', B, 5000],
    ])
    expect(expenseLedger([plan], ctx).map((r) => r.amount)).toEqual([120000])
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

describe('likely duplicate', () => {
  const base = {
    id: 'a',
    orgId: 'o',
    createdBy: null,
    createdAt: '',
    updatedAt: '',
    description: 'Domain renewal',
    vendor: 'Registrar',
    category: 'infra',
    tag: '',
    amount: 4_990,
    currency: 'BRL',
    kind: 'once',
    boughtOn: '2026-12-10',
    firstPaymentOn: '2026-12-10',
    installments: 1,
    every: 'month',
    endsOn: null,
    coversMonths: null,
    owner: 'all',
    split: 'equal',
    shares: [],
  } satisfies Expense
  const typed = {
    amount: 4_990,
    currency: 'brl',
    kind: 'once' as const,
    boughtOn: '2026-12-12',
    vendor: ' registrar ',
    description: 'Something else',
  }

  it('finds the same amount, currency and vendor bought within 3 days', () => {
    expect(likelyDuplicate(typed, [base])?.id).toBe('a')
    expect(
      likelyDuplicate({ ...typed, vendor: '', description: 'domain  RENEWAL' }, [base])?.id,
    ).toBe('a')
  })

  it('leaves out other amounts, days far apart, another way of paying and the one being edited', () => {
    expect(likelyDuplicate({ ...typed, amount: 4_991 }, [base])).toBeNull()
    expect(likelyDuplicate({ ...typed, boughtOn: '2026-12-14' }, [base])).toBeNull()
    expect(likelyDuplicate({ ...typed, kind: 'recurring' }, [base])).toBeNull()
    expect(likelyDuplicate({ ...typed, vendor: '', description: '' }, [base])).toBeNull()
    expect(likelyDuplicate(typed, [base], 'a')).toBeNull()
  })
})
