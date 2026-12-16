import { describe, expect, it } from 'vitest'
import { moneyHealth, SHOWN_REASONS } from './money-health'

const at = (day: string) => new Date(`${day}T12:00:00Z`)
const problem = (extra: {
  status: 'pending' | 'overdue' | 'failed'
  failure?: string
  currency?: string
  count?: number
  amount?: number
  oldest?: Date
}) => ({
  projectId: 'p1',
  failure: '',
  currency: 'BRL',
  count: 1,
  amount: 1000,
  oldest: at('2026-11-10'),
  ...extra,
})
const refunds = (extra: Partial<Parameters<typeof moneyHealth>[1][number]> = {}) => ({
  projectId: 'p1',
  currency: 'BRL',
  paidCount: 0,
  paidAmount: 0,
  refundCount: 0,
  refundAmount: 0,
  disputes: {
    open: { count: 0, amount: 0 },
    won: { count: 0, amount: 0 },
    lost: { count: 0, amount: 0 },
  },
  ...extra,
})
// 1 USD = 5 BRL, the organization in BRL; amounts never rounded.
const convert = (amount: number, currency: string) => (currency === 'USD' ? amount * 5 : amount)

describe('moneyHealth', () => {
  it('sums every product and currency, converted, keeping the oldest open charge', () => {
    const h = moneyHealth(
      [
        problem({ status: 'overdue', amount: 790, oldest: at('2026-11-12') }),
        problem({ status: 'overdue', currency: 'USD', amount: 199, oldest: at('2026-11-02') }),
        problem({ status: 'pending', count: 3, amount: 4500 }),
      ],
      [],
      [],
      convert,
    )
    expect(h.overdue).toEqual({ count: 2, amount: 790 + 995, oldest: at('2026-11-02') })
    expect(h.pending).toEqual({ count: 3, amount: 4500, oldest: at('2026-11-10') })
    expect(h.declined.count).toBe(0)
    expect(h.trials).toBeNull()
    expect(h.refunds.rate).toBeNull()
  })

  it('groups refusals by reason across products, most frequent first, the rest as other', () => {
    const reasons = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const h = moneyHealth(
      [
        ...reasons.map((failure, i) =>
          problem({ status: 'failed', failure, count: 10 - i, amount: 100 }),
        ),
        { ...problem({ status: 'failed', failure: 'a', count: 5 }), projectId: 'p2' },
      ],
      [],
      [],
      convert,
    )
    expect(h.declined.reasons[0]).toEqual({ reason: 'a', count: 15, amount: 1100 })
    expect(h.declined.reasons).toHaveLength(SHOWN_REASONS + 1)
    expect(h.declined.reasons.at(-1)).toEqual({ reason: 'other', count: 3 + 4, amount: 200 })
    expect(h.declined.count).toBe(reasons.reduce((n, _, i) => n + 10 - i, 0) + 5)
  })

  it('gives refund and chargeback rates from what was paid', () => {
    const h = moneyHealth(
      [],
      [
        refunds({
          paidCount: 40,
          paidAmount: 200_000,
          refundCount: 2,
          refundAmount: 9_990,
          disputes: {
            open: { count: 1, amount: 4_990 },
            won: { count: 0, amount: 0 },
            lost: { count: 1, amount: 4_990 },
          },
        }),
        refunds({
          currency: 'USD',
          paidCount: 10,
          paidAmount: 10_000,
          refundCount: 1,
          refundAmount: 1_999,
        }),
      ],
      [],
      convert,
    )
    expect(h.refunds).toEqual({
      count: 3,
      amount: 9_990 + 9_995,
      rate: ((9_990 + 9_995) / 250_000) * 100,
    })
    expect(h.chargebacks.rate).toBe(4)
    expect(h.chargebacks.lost).toEqual({ count: 1, amount: 4_990 })
  })

  it('reports trial conversion only when trials ended', () => {
    const trial = { projectId: 'p1', started: 4, ended: 0, converted: 0, inTrial: 4 }
    expect(moneyHealth([], [], [trial], convert).trials).toEqual({
      started: 4,
      ended: 0,
      converted: 0,
      inTrial: 4,
      rate: null,
    })
    const h = moneyHealth(
      [],
      [],
      [
        { ...trial, ended: 3, converted: 2 },
        { ...trial, projectId: 'p2', ended: 1, converted: 0 },
      ],
      convert,
    )
    expect(h.trials).toMatchObject({ started: 8, ended: 4, converted: 2, rate: 50, inTrial: 8 })
  })
})
