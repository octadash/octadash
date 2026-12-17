import { describe, expect, it } from 'vitest'
import { addMonths, paceOf, runwayOf } from './runway'

const month = (m: string, gross: number, deductions: number, costs: number) => ({
  month: m,
  gross,
  deductions,
  costs,
  result: gross - deductions - costs,
})

describe('paceOf', () => {
  const series = [
    month('2026-08', 0, 0, 9000),
    month('2026-09', 10000, 1000, 15000),
    month('2026-10', 20000, 2000, 15000),
    month('2026-11', 30000, 3000, 15000),
    month('2026-12', 99000, 0, 0),
  ]

  it('averages the last 3 closed months, leaving the open one out', () => {
    const pace = paceOf(series, '2026-12', '2026-12')
    expect(pace?.months).toEqual(['2026-09', '2026-10', '2026-11'])
    expect(pace).toMatchObject({ gross: 20000, deductions: 2000, costs: 15000, result: 3000 })
    expect(pace?.burn).toBeNull()
    // 10% goes to fees and tax: 15000 / 0.9.
    expect(pace?.breakEven).toBe(16667)
    expect(pace?.gap).toBe(0)
  })

  it('burns when the average result is negative, and says how far break-even is', () => {
    const pace = paceOf(series, '2026-09', '2026-12')
    expect(pace?.months).toEqual(['2026-08', '2026-09'])
    expect(pace?.result).toBe(-7500)
    expect(pace?.burn).toBe(7500)
    expect(pace?.gap).toBe((pace?.breakEven ?? 0) - 5000)
  })

  it('needs a closed month', () => {
    expect(paceOf([month('2026-12', 1, 0, 0)], '2026-12', '2026-12')).toBeNull()
  })

  it('has no break-even when fees and tax take everything', () => {
    expect(paceOf([month('2026-11', 100, 100, 50)], '2026-12', '2026-12')?.breakEven).toBeNull()
  })
})

describe('runwayOf', () => {
  it('counts the months the cash lasts from the day it was typed', () => {
    expect(runwayOf(30000, '2026-12-10', 10000)).toEqual({ months: 3, until: '2027-03' })
    expect(runwayOf(25000, '2026-12-10', 10000)?.until).toBe('2027-02')
  })

  it('does not run out without burn', () => {
    expect(runwayOf(30000, '2026-12-10', null)).toBeNull()
  })

  it('adds months across years', () => {
    expect(addMonths('2026-11', 14)).toBe('2028-01')
  })
})
