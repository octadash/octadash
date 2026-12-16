import { describe, expect, it } from 'vitest'
import { breakdownRows, cancellationRows } from './money-breakdown'

describe('breakdownRows', () => {
  it('joins revenue, customers and MRR per value, largest first, with shares', () => {
    const rows = breakdownRows(
      [
        { key: 'pro', connectionId: 'c1', amount: 3000 },
        { key: 'pro', connectionId: 'c1', amount: 1000 },
        { key: 'basic', connectionId: 'c1', amount: 1000 },
        // The same id in another account is another plan.
        { key: 'pro', connectionId: 'c2', amount: 0 },
      ],
      [{ key: 'pro', connectionId: 'c1', customers: 3 }],
      [
        { key: 'pro', connectionId: 'c2', mrr: 500, count: 1 },
        { key: 'basic', connectionId: 'c1', mrr: 200, count: 2 },
      ],
    )
    expect(rows.map((r) => [r.connectionId, r.key, r.revenue, r.share, r.mrr])).toEqual([
      ['c1', 'pro', 4000, 80, 0],
      ['c1', 'basic', 1000, 20, 200],
      ['c2', 'pro', 0, 0, 500],
    ])
    expect(rows[0]?.customers).toBe(3)
    expect(rows[1]?.subscriptions).toBe(2)
  })

  it('sums what does not fit as Others, but never hides a single row behind it', () => {
    const revenue = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ key: `k${i}`, connectionId: '', amount: 100 - i }))
    expect(breakdownRows(revenue(3), [], [], 2)).toHaveLength(3)
    const rows = breakdownRows(revenue(5), [], [], 2)
    expect(rows.map((r) => r.key)).toEqual(['k0', 'k1', '*'])
    expect(rows[2]?.revenue).toBe(98 + 97 + 96)
  })

  it('leaves out values with nothing to show', () => {
    expect(breakdownRows([{ key: 'x', connectionId: '', amount: 0 }], [], [])).toEqual([])
  })
})

describe('cancellationRows', () => {
  it('counts a store billing error as a failed payment and puts the unknown last', () => {
    const r = cancellationRows([
      { reason: '', count: 5, mrr: 500 },
      { reason: 'billing_error', count: 1, mrr: 100 },
      { reason: 'payment_failed', count: 2, mrr: 200 },
      { reason: 'too_expensive', count: 2, mrr: 300 },
    ])
    expect(r.total).toBe(10)
    expect(r.mrr).toBe(1100)
    expect(r.rows.map((x) => [x.reason, x.count, x.share])).toEqual([
      ['payment_failed', 3, 30],
      ['too_expensive', 2, 20],
      ['', 5, 50],
    ])
  })
})
