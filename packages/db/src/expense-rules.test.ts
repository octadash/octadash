import { describe, expect, it } from 'vitest'
import {
  addMonths,
  checkExpense,
  divideCharge,
  type ExpenseInput,
  expenseCharges,
  splitCents,
  taxRateFor,
} from './expense-rules'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'

const base: ExpenseInput = {
  description: 'NFC plates',
  vendor: '',
  category: 'marketing',
  tag: '',
  amount: 20000,
  currency: 'BRL',
  kind: 'installments',
  boughtOn: '2026-11-29',
  firstPaymentOn: '2027-01-10',
  installments: 3,
  every: 'month',
  endsOn: null,
  owner: 'product',
  split: 'percent',
  shares: [{ projectId: A, percent: null }],
}

describe('splitCents and addMonths', () => {
  it('keeps every cent: the first parts carry what is left', () => {
    expect(splitCents(20000, 3)).toEqual([6667, 6667, 6666])
    expect(splitCents(2990, 1)).toEqual([2990])
  })
  it('stays in the month when it has fewer days', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(addMonths('2026-11-10', 2)).toBe('2027-01-10')
    expect(addMonths('2026-12-15', 12)).toBe('2027-12-15')
  })
})

describe('expenseCharges', () => {
  it('puts each installment on its month from the first payment', () => {
    expect(expenseCharges(base, 'paid', '2026-01-01', '2027-12-31')).toEqual([
      { day: '2027-01-10', amount: 6667, number: 1, of: 3 },
      { day: '2027-02-10', amount: 6667, number: 2, of: 3 },
      { day: '2027-03-10', amount: 6666, number: 3, of: 3 },
    ])
  })
  it('counts the whole purchase on the day it was bought on the bought basis', () => {
    expect(expenseCharges(base, 'bought', '2026-11-01', '2026-11-30')).toEqual([
      { day: '2026-11-29', amount: 20000, number: 1, of: 3 },
    ])
  })
  it('charges a subscription until it ends or the period does', () => {
    const sub = { ...base, kind: 'recurring' as const, installments: 1, amount: 10000 }
    const open = expenseCharges(sub, 'paid', '2027-02-01', '2027-04-30')
    expect(open.map((c) => [c.day, c.number])).toEqual([
      ['2027-02-10', 2],
      ['2027-03-10', 3],
      ['2027-04-10', 4],
    ])
    const ended = expenseCharges(
      { ...sub, endsOn: '2027-02-28' },
      'paid',
      '2027-01-01',
      '2027-12-31',
    )
    expect(ended).toHaveLength(2)
    const yearly = expenseCharges({ ...sub, every: 'year' }, 'paid', '2027-01-01', '2029-12-31')
    expect(yearly.map((c) => c.day)).toEqual(['2027-01-10', '2028-01-10', '2029-01-10'])
  })
  it('counts a tax on the month it is about', () => {
    const tax = { ...base, kind: 'once' as const, installments: 1, category: 'tax' as const }
    expect(expenseCharges(tax, 'paid', '2026-11-01', '2026-11-30')).toHaveLength(1)
  })
})

describe('divideCharge', () => {
  const ctx = { exists: (id: string) => id !== C, active: [A, B] }
  it('sends what the percents leave to general', () => {
    const parts = divideCharge(
      {
        owner: 'products',
        split: 'percent',
        shares: [
          { projectId: A, percent: 20 },
          { projectId: B, percent: 10 },
        ],
      },
      10000,
      ctx,
    )
    expect(parts).toEqual([
      { projectId: A, amount: 2000 },
      { projectId: B, amount: 1000 },
      { projectId: null, amount: 7000 },
    ])
  })
  it('divides every product equally and keeps the cents', () => {
    const parts = divideCharge({ owner: 'all', split: 'equal', shares: [] }, 10001, {
      ...ctx,
      active: [A, B, C].filter(ctx.exists),
    })
    expect(parts).toEqual([
      { projectId: A, amount: 5001 },
      { projectId: B, amount: 5000 },
    ])
  })
  it('weighs by traffic and gives a deleted product part to general', () => {
    const weight = (id: string) => (id === A ? 3 : 1)
    expect(
      divideCharge(
        {
          owner: 'products',
          split: 'traffic',
          shares: [
            { projectId: A, percent: null },
            { projectId: B, percent: null },
          ],
        },
        1000,
        { ...ctx, weight },
      ),
    ).toEqual([
      { projectId: A, amount: 750 },
      { projectId: B, amount: 250 },
    ])
    expect(
      divideCharge(
        { owner: 'product', split: 'percent', shares: [{ projectId: C, percent: null }] },
        500,
        ctx,
      ),
    ).toEqual([{ projectId: null, amount: 500 }])
  })
  it('counts ignored expenses nowhere and general ones in general', () => {
    expect(divideCharge({ owner: 'ignore', split: 'percent', shares: [] }, 500, ctx)).toEqual([])
    expect(divideCharge({ owner: 'general', split: 'percent', shares: [] }, 2990, ctx)).toEqual([
      { projectId: null, amount: 2990 },
    ])
  })
})

describe('checkExpense', () => {
  it('accepts a good expense and names the wrong field', () => {
    expect(checkExpense(base)).toBeNull()
    expect(checkExpense({ ...base, amount: 0 })).toBe('amount')
    expect(checkExpense({ ...base, shares: [] })).toBe('shares')
    expect(
      checkExpense({
        ...base,
        owner: 'products',
        shares: [
          { projectId: A, percent: 70 },
          { projectId: B, percent: 40 },
        ],
      }),
    ).toBe('percent')
    expect(checkExpense({ ...base, kind: 'once' })).toBe('installments')
  })
})

describe('taxRateFor', () => {
  it('uses the product rate, else the organization rate', () => {
    const rates = [
      { projectId: null, percent: 6 },
      { projectId: A, percent: 0 },
    ]
    expect(taxRateFor(rates, A)).toBe(0)
    expect(taxRateFor(rates, B)).toBe(6)
    expect(taxRateFor([], B)).toBeNull()
  })
})
