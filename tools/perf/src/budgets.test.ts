import { describe, expect, it } from 'vitest'
import { budgetFor, check, type Measure, percentile, table } from './budgets'

const measure = (over: Partial<Measure> = {}): Measure => ({
  name: 'traffic all',
  p50: 300,
  p95: 400,
  rows: 1_000_000,
  queries: 6,
  ...over,
})

describe('percentile', () => {
  it('takes the nearest rank', () => {
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3)
    expect(percentile([5, 1, 4, 2, 3], 95)).toBe(5)
    expect(percentile([7], 95)).toBe(7)
    expect(percentile([], 95)).toBe(0)
  })
})

describe('budgetFor', () => {
  it('gives time three times the run, never under half a second', () => {
    expect(budgetFor(measure({ p95: 1234 })).p95Ms).toBe(3800)
    expect(budgetFor(measure({ p95: 20 })).p95Ms).toBe(500)
  })

  it('gives rows half more, never under 100,000, and keeps the query count', () => {
    const budget = budgetFor(measure({ rows: 1_000_000, queries: 6 }))
    expect(budget.rows).toBe(1_500_000)
    expect(budgetFor(measure({ rows: 2_000 })).rows).toBe(100_000)
    expect(budget.queries).toBe(6)
  })
})

describe('check', () => {
  const budgets = { 'traffic all': { p95Ms: 1000, rows: 2_000_000, queries: 6 } }

  it('passes a case within its budget', () => {
    const [result] = check([measure()], budgets)
    expect(result?.over).toEqual([])
    expect(result?.slow).toEqual([])
  })

  it('fails on more rows or more queries', () => {
    const [result] = check([measure({ rows: 3_000_000, queries: 7 })], budgets)
    expect(result?.over).toEqual(['rows 3000000 > 2000000', 'queries 7 > 6'])
  })

  it('keeps time apart from work', () => {
    const [result] = check([measure({ p95: 1500 })], budgets)
    expect(result?.over).toEqual([])
    expect(result?.slow).toEqual(['p95 1500 > 1000 ms'])
  })

  it('fails a case with no budget', () => {
    const [result] = check([measure({ name: 'new screen' })], budgets)
    expect(result?.over).toEqual(['no budget: run with --update'])
  })

  it('reads budgets written before queries were counted', () => {
    const [result] = check([measure({ queries: 40 })], {
      'traffic all': { p95Ms: 1000, rows: 2_000_000 },
    })
    expect(result?.over).toEqual([])
  })
})

describe('table', () => {
  it('shows one line per case with what went over', () => {
    const lines = table(
      check([measure({ rows: 3_000_000 })], {
        'traffic all': { p95Ms: 1000, rows: 2_000_000, queries: 6 },
      }),
    ).split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[2]).toContain('over: rows 3000000 > 2000000')
  })
})
