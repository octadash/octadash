import { describe, expect, it } from 'vitest'
import {
  addDays,
  aiOutgrowsRevenue,
  chargeSpan,
  churnAfterErrors,
  quietCharges,
  weekOf,
} from './money-signals'

const charges = { quiet: 12, usual: 5, traffic: 70 }

describe('visits but no charges', () => {
  it('raises when nobody reaches the gateway while visits keep their pace', () => {
    const judged = quietCharges(
      { charges: 0, views: 900, chargesBefore: 70, viewsBefore: 7000 },
      charges,
    )
    expect(judged).toEqual({ quiet: true, expected: 10, usualViews: 1000 })
  })

  it('stays quiet with one charge, even a failed one', () => {
    expect(
      quietCharges({ charges: 1, views: 900, chargesBefore: 70, viewsBefore: 7000 }, charges).quiet,
    ).toBe(false)
  })

  it('leaves out products with few charges in those hours', () => {
    expect(
      quietCharges({ charges: 0, views: 900, chargesBefore: 21, viewsBefore: 7000 }, charges).quiet,
    ).toBe(false)
  })

  it('leaves out quiet hours: fewer visits explain fewer charges', () => {
    expect(
      quietCharges({ charges: 0, views: 500, chargesBefore: 70, viewsBefore: 7000 }, charges).quiet,
    ).toBe(false)
  })

  it('reads 1 to 48 hours', () => {
    expect(chargeSpan({})).toBe(12)
    expect(chargeSpan({ quiet: 0 })).toBe(1)
    expect(chargeSpan({ quiet: 100 })).toBe(48)
  })
})

describe('cancellations after errors', () => {
  const rule = { cancels: 3, hit: 50 }

  it('raises when most who left were hit, far more than the paying ones', () => {
    expect(churnAfterErrors({ ended: 4, endedHit: 3, paying: 100, payingHit: 10 }, rule)).toEqual({
      churned: true,
      percent: 75,
      usualPercent: 10,
    })
  })

  it('says nothing when errors hit almost everyone anyway', () => {
    expect(
      churnAfterErrors({ ended: 4, endedHit: 3, paying: 100, payingHit: 60 }, rule).churned,
    ).toBe(false)
  })

  it('needs enough cancellations', () => {
    expect(
      churnAfterErrors({ ended: 2, endedHit: 2, paying: 100, payingHit: 5 }, rule).churned,
    ).toBe(false)
  })

  it('needs enough of them hit', () => {
    expect(
      churnAfterErrors({ ended: 10, endedHit: 4, paying: 100, payingHit: 5 }, rule).churned,
    ).toBe(false)
  })
})

describe('AI cost growing faster than revenue', () => {
  const rule = { rise: 50, weekly: 10 }

  it('raises when AI doubles and revenue stays flat', () => {
    const judged = aiOutgrowsRevenue(
      { ai: 40, aiBefore: 80, revenue: 1000, revenueBefore: 4000 },
      rule,
    )
    expect(judged.outgrows).toBe(true)
    expect(judged.aiRise).toBe(100)
    expect(judged.revenueRise).toBe(0)
  })

  it('stays quiet when revenue grows along', () => {
    expect(
      aiOutgrowsRevenue({ ai: 40, aiBefore: 80, revenue: 1600, revenueBefore: 4000 }, rule)
        .outgrows,
    ).toBe(false)
  })

  it('leaves out small AI bills', () => {
    expect(
      aiOutgrowsRevenue({ ai: 8, aiBefore: 16, revenue: 1000, revenueBefore: 4000 }, rule).outgrows,
    ).toBe(false)
  })

  it('leaves out products with no revenue or no AI before', () => {
    expect(
      aiOutgrowsRevenue({ ai: 40, aiBefore: 80, revenue: 0, revenueBefore: 0 }, rule).outgrows,
    ).toBe(false)
    expect(
      aiOutgrowsRevenue({ ai: 40, aiBefore: 0, revenue: 1000, revenueBefore: 4000 }, rule).outgrows,
    ).toBe(false)
  })

  it('places days in the week or the 4 weeks before', () => {
    expect(addDays('2026-12-16', -7)).toBe('2026-12-09')
    expect(weekOf('2026-12-15', '2026-12-16')).toBe('week')
    expect(weekOf('2026-12-09', '2026-12-16')).toBe('week')
    expect(weekOf('2026-12-08', '2026-12-16')).toBe('before')
    expect(weekOf('2026-11-11', '2026-12-16')).toBe('before')
    expect(weekOf('2026-11-10', '2026-12-16')).toBe(null)
    expect(weekOf('2026-12-16', '2026-12-16')).toBe(null)
  })
})
