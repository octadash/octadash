import { describe, expect, it } from 'vitest'
import {
  addMonths,
  cohortRows,
  concentrationOf,
  methodRows,
  recoveryOf,
  retentionOf,
} from './money-depth'

describe('retentionOf', () => {
  const base = {
    start: 100_000,
    expansion: 10_000,
    contraction: 5_000,
    churn: 15_000,
    churned: 3,
    customersStart: 30,
    customersEnd: 40,
    mrrEnd: 120_000,
    from: new Date('2026-11-01T00:00:00Z'),
    to: new Date('2026-12-01T00:00:00Z'),
  }
  it('works out NRR, GRR, ARPU, monthly churn and LTV', () => {
    const r = retentionOf(base)
    expect(r.nrr).toBe(90)
    expect(r.grr).toBe(80)
    expect(r.arpu).toBe(3000)
    expect(r.churn).toBe(10)
    expect(r.ltv).toBe(30_000)
  })
  it('turns a shorter period into a monthly churn and leaves LTV out without churn', () => {
    const week = retentionOf({ ...base, to: new Date('2026-11-16T00:00:00Z') })
    expect(week.churn).toBe(20)
    const none = retentionOf({ ...base, churn: 0, churned: 0 })
    expect(none.ltv).toBeNull()
    expect(none.nrr).toBe(105)
    expect(none.grr).toBe(95)
  })
  it('says nothing without MRR at the start', () => {
    const r = retentionOf({ ...base, start: 0, customersStart: 0 })
    expect(r).toMatchObject({ nrr: null, grr: null, churn: null, ltv: null, arpu: 3000 })
  })
})

describe('methodRows', () => {
  it('adds days up per method and leaves charges without a fee out of the share', () => {
    const rows = methodRows([
      {
        method: 'card',
        count: 2,
        paid: 15000,
        refunded: 0,
        fee: 499,
        withFee: 1,
        paidWithFee: 10000,
      },
      { method: 'pix', count: 1, paid: 2000, refunded: 0, fee: 20, withFee: 1, paidWithFee: 2000 },
      {
        method: 'card',
        count: 1,
        paid: 5000,
        refunded: 500,
        fee: 250,
        withFee: 1,
        paidWithFee: 5000,
      },
      { method: 'boleto', count: 1, paid: 3000, refunded: 0, fee: 0, withFee: 0, paidWithFee: 0 },
    ])
    expect(rows.map((r) => r.method)).toEqual(['card', 'boleto', 'pix'])
    expect(rows[0]).toMatchObject({ count: 3, paid: 20000, refunded: 500, fee: 749, noFee: 1 })
    expect(rows[0]?.feeShare).toBeCloseTo(4.993, 3)
    expect(rows[1]?.feeShare).toBeNull()
    expect(rows[2]?.feeShare).toBe(1)
  })
})

describe('concentrationOf', () => {
  it('finds the share of the biggest customers and how few make half', () => {
    const c = concentrationOf([5000, 100, 3000, 0, -200, 1900])
    expect(c).toMatchObject({ customers: 4, total: 10000, half: 1, top10: 100 })
    expect(c.top1).toBe(50)
    expect(concentrationOf([])).toMatchObject({ customers: 0, top1: null })
  })
})

describe('cohortRows', () => {
  it('lines each cohort up from its first month to this one', () => {
    expect(addMonths('2026-11', 2)).toBe('2027-01')
    const rows = cohortRows(
      [
        { cohort: '2026-10', month: '2026-10', customers: 2, amount: 4000 },
        { cohort: '2026-10', month: '2026-11', customers: 1, amount: 1000 },
        { cohort: '2026-10', month: '2026-11', customers: 1, amount: 1000 },
        { cohort: '2026-12', month: '2026-12', customers: 1, amount: 500 },
      ],
      ['2026-10', '2026-11', '2026-12'],
      '2026-12',
    )
    expect(rows[0]?.months).toEqual([
      { amount: 4000, customers: 2, share: 100 },
      { amount: 2000, customers: 2, share: 50 },
      { amount: 0, customers: 0, share: 0 },
    ])
    expect(rows[1]).toMatchObject({
      customers: 0,
      months: [{ amount: 0, share: null }, { amount: 0 }],
    })
    expect(rows[2]?.months).toHaveLength(1)
  })
})

describe('recoveryOf', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 10, day))
  it('sorts failing subscriptions into recovered, still open and lost', () => {
    const r = recoveryOf(
      [
        { failedAt: at(1), amount: 1000, recoveredAt: at(3), recovered: 1000 },
        { failedAt: at(2), amount: 2000, recoveredAt: at(10), recovered: 1900 },
        { failedAt: at(2), amount: 500, recoveredAt: null, recovered: 0 },
        { failedAt: at(25), amount: 700, recoveredAt: null, recovered: 0 },
      ],
      at(30),
      15,
    )
    expect(r).toMatchObject({
      failing: 4,
      recovered: 2,
      recoveredAmount: 2900,
      open: 1,
      openAmount: 700,
      lost: 1,
      lostAmount: 500,
      medianDays: 5,
    })
    expect(r.rate).toBeCloseTo(66.67, 1)
    expect(recoveryOf([], at(30), 30)).toMatchObject({ failing: 0, rate: null, medianDays: null })
  })
})
