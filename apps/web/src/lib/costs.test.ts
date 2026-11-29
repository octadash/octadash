import { describe, expect, it } from 'vitest'
import {
  costPeriod,
  costsHref,
  daysBetween,
  forecastMonth,
  marginOf,
  parseAmount,
  parseCostsState,
  unbilledCalls,
} from './costs'

describe('costs state', () => {
  it('defaults to this month', () => {
    expect(parseCostsState({})).toEqual({ period: { id: 'month' } })
    expect(parseCostsState({ period: '7d' })).toEqual({ period: { id: '7d' } })
    // Costs come by the day: no 24 hours.
    expect(parseCostsState({ period: '24h' })).toEqual({ period: { id: 'month' } })
    expect(costsHref('/all/costs', { period: { id: 'month' } })).toBe('/all/costs')
    expect(costsHref('/all/costs', { period: { id: '30d' } })).toBe('/all/costs?period=30d')
    expect(
      costsHref('/all/costs', { period: { id: 'custom', from: '2026-11-01', to: '2026-11-15' } }),
    ).toBe('/all/costs?from=2026-11-01&to=2026-11-15')
  })
})

describe('costPeriod', () => {
  it('compares this month with the same days of last month', () => {
    expect(costPeriod({ id: 'month' }, '2026-11-28')).toEqual({
      from: '2026-11-01',
      to: '2026-11-28',
      previous: { from: '2026-10-01', to: '2026-10-28' },
    })
    expect(costPeriod({ id: 'month' }, '2026-03-31').previous).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    })
  })

  it('compares the last days with as many before', () => {
    expect(costPeriod({ id: '7d' }, '2026-11-28')).toEqual({
      from: '2026-11-22',
      to: '2026-11-28',
      previous: { from: '2026-11-15', to: '2026-11-21' },
    })
    expect(
      costPeriod({ id: 'custom', from: '2026-11-20', to: '2026-12-05' }, '2026-11-28'),
    ).toEqual({
      from: '2026-11-20',
      to: '2026-11-28',
      previous: { from: '2026-11-11', to: '2026-11-19' },
    })
    expect(daysBetween('2026-11-29', '2026-12-02')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ])
  })
})

describe('forecast and margin', () => {
  it('adds the last week’s daily average for each day left', () => {
    expect(forecastMonth(2800, 700, '2026-11-28')).toBe(3000)
  })
  it('is null without revenue', () => {
    expect(marginOf(1000, 130)).toBe(87)
    expect(marginOf(0, 10)).toBeNull()
  })
})

describe('parseAmount', () => {
  it('reads both decimal styles and thousands', () => {
    expect(parseAmount('1500')).toBe(150_000)
    expect(parseAmount('1,500.50')).toBe(150_050)
    expect(parseAmount('1.500,50')).toBe(150_050)
    expect(parseAmount('49,9')).toBe(4990)
    expect(parseAmount('US$ 20')).toBe(2000)
    expect(parseAmount('1.500')).toBe(150_000)
    expect(parseAmount('5000', 0)).toBe(5000)
  })
  it('refuses what is not an amount', () => {
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('abc')).toBeNull()
    expect(parseAmount('-5')).toBeNull()
  })
})

describe('unbilledCalls', () => {
  const calls = [
    { projectId: 'shop', day: '2026-11-27', cost: 1 },
    { projectId: 'shop', day: '2026-11-28', cost: 2 },
    { projectId: 'blog', day: '2026-11-27', cost: 3 },
  ]
  it('keeps only the days after the last one the bill has', () => {
    const billed = [
      { connectionId: 'router', day: '2026-11-26' },
      { connectionId: 'router', day: '2026-11-27' },
    ]
    const shares = [{ connectionId: 'router', projectId: 'shop' }]
    expect(unbilledCalls(calls, billed, shares)).toEqual([
      { projectId: 'shop', day: '2026-11-28', cost: 2 },
      // No bill gives this product a part: its calls count every day.
      { projectId: 'blog', day: '2026-11-27', cost: 3 },
    ])
  })
  it('counts every call when the bill has no day yet', () => {
    expect(unbilledCalls(calls, [], [{ connectionId: 'router', projectId: 'shop' }])).toEqual(calls)
  })
})
