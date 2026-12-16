import { describe, expect, it } from 'vitest'
import {
  addMonths,
  cardDueDate,
  checkCard,
  checkExpense,
  divideCharge,
  type ExpenseInput,
  expenseCharges,
  parseBasis,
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
  coversMonths: null,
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
  it('counts the whole purchase on the day bought on the use basis, without months of use', () => {
    expect(expenseCharges(base, 'use', '2026-11-01', '2026-11-30')).toEqual([
      { day: '2026-11-29', amount: 20000, number: 1, of: 3 },
    ])
  })
  it('spreads a purchase over the months it pays for, however it was paid', () => {
    const plan = {
      ...base,
      kind: 'once' as const,
      installments: 1,
      amount: 191988,
      coversMonths: 12,
    }
    const months = expenseCharges(plan, 'use', '2026-01-01', '2028-12-31')
    expect(months).toHaveLength(12)
    expect(months[0]).toEqual({ day: '2026-11-29', amount: 15999, number: 1, of: 12 })
    expect(months[11]?.day).toBe('2027-10-29')
    expect(months.reduce((n, c) => n + c.amount, 0)).toBe(191988)
    // Paid basis: the whole plan the day it is paid.
    expect(expenseCharges(plan, 'paid', '2026-01-01', '2028-12-31')).toEqual([
      { day: '2027-01-10', amount: 191988, number: 1, of: 1 },
    ])
    // In installments, still the months of use.
    const card = { ...base, coversMonths: 12 }
    expect(expenseCharges(card, 'use', '2027-03-01', '2027-03-31')).toEqual([
      { day: '2027-03-29', amount: 1667, number: 5, of: 12 },
    ])
  })
  it('spreads each yearly charge over its 12 months on the use basis', () => {
    const yearly = {
      ...base,
      kind: 'recurring' as const,
      installments: 1,
      amount: 120000,
      every: 'year' as const,
      firstPaymentOn: '2026-05-05',
    }
    const nov = expenseCharges(yearly, 'use', '2026-11-01', '2026-11-30')
    expect(nov).toEqual([{ day: '2026-11-05', amount: 10000, number: 1, of: null }])
    const next = expenseCharges(yearly, 'use', '2027-05-01', '2027-05-31')
    expect(next).toEqual([{ day: '2027-05-05', amount: 10000, number: 2, of: null }])
    const ended = expenseCharges(
      { ...yearly, endsOn: '2026-05-31' },
      'use',
      '2027-04-01',
      '2027-06-30',
    )
    expect(ended.map((c) => c.day)).toEqual(['2027-04-05'])
    const monthly = { ...yearly, every: 'month' as const }
    expect(expenseCharges(monthly, 'use', '2026-11-01', '2026-11-30')).toEqual(
      expenseCharges(monthly, 'paid', '2026-11-01', '2026-11-30'),
    )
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

describe('parseBasis', () => {
  it('opens on the months of use and reads the old name', () => {
    expect(parseBasis(undefined)).toBe('use')
    expect(parseBasis('paid')).toBe('paid')
    expect(parseBasis('bought')).toBe('use')
  })
})

describe('checkExpense covers', () => {
  it('takes 1 to 120 months, not on a subscription', () => {
    expect(checkExpense({ ...base, coversMonths: 12 })).toBeNull()
    expect(checkExpense({ ...base, coversMonths: 0 })).toBe('covers')
    expect(checkExpense({ ...base, coversMonths: 121 })).toBe('covers')
    expect(checkExpense({ ...base, kind: 'recurring', installments: 1, coversMonths: 12 })).toBe(
      'covers',
    )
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

describe('cardDueDate', () => {
  it('pays a purchase before the closing day on this bill', () => {
    // Closes on the 5th, due on the 12th: bought on the 3rd, due the 12th.
    expect(cardDueDate('2026-12-03', 5, 12)).toBe('2026-12-12')
  })

  it('moves a purchase on or after the closing day to the next bill', () => {
    expect(cardDueDate('2026-12-05', 5, 12)).toBe('2027-01-12')
    expect(cardDueDate('2026-12-20', 5, 12)).toBe('2027-01-12')
  })

  it('pays the month after closing when the due day comes first', () => {
    // Closes on the 25th, due on the 5th.
    expect(cardDueDate('2026-12-10', 25, 5)).toBe('2027-01-05')
    expect(cardDueDate('2026-12-26', 25, 5)).toBe('2027-02-05')
  })

  it('keeps days past the end of a month on its last day', () => {
    expect(cardDueDate('2027-02-10', 30, 31)).toBe('2027-02-28')
    expect(cardDueDate('2027-01-31', 31, 10)).toBe('2027-03-10')
  })
})

describe('checkCard', () => {
  it('needs a name and days of the month', () => {
    expect(checkCard({ name: 'Visa', closingDay: 5, dueDay: 12 })).toBeNull()
    expect(checkCard({ name: ' ', closingDay: 5, dueDay: 12 })).toBe('name')
    expect(checkCard({ name: 'Visa', closingDay: 0, dueDay: 12 })).toBe('days')
    expect(checkCard({ name: 'Visa', closingDay: 5, dueDay: 32 })).toBe('days')
  })
})
