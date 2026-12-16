import { describe, expect, it } from 'vitest'
import { findQuiet, quietAfter, stillQuiet } from './quiet'

const at = new Date('2026-12-16T12:00:00Z')
const minutesAgo = (m: number) => new Date(at.getTime() - m * 60_000)
const org = 'org-1'
const heard = (projectId: string, m: number, orgId = org) => ({
  orgId,
  projectId,
  service: 'events',
  at: minutesAgo(m),
})
const rhythm = (projectId: string, events: number, hours: number, orgId = org) => ({
  orgId,
  projectId,
  events,
  hours,
})
const params = () => ({ products: 2, steady: 20, silence: 30 })

describe('products stopped together', () => {
  it('waits the silence or three usual gaps, whichever is longer', () => {
    expect(quietAfter(10_000, 30)).toBe(30)
    expect(quietAfter(48, 30)).toBe(90)
    expect(quietAfter(0, 30)).toBe(Number.POSITIVE_INFINITY)
  })

  it('finds the steady products that went quiet, the first to stop first', () => {
    const found = findQuiet(
      [heard('a', 45), heard('b', 120), heard('c', 2), heard('night', 300)],
      [rhythm('a', 5000, 24), rhythm('b', 5000, 23), rhythm('c', 5000, 24), rhythm('night', 50, 8)],
      params,
      at,
    )
    expect(found).toEqual([
      {
        orgId: org,
        quiet: [
          { projectId: 'b', last: minutesAgo(120) },
          { projectId: 'a', last: minutesAgo(45) },
        ],
        steady: 3,
      },
    ])
  })

  it('keeps organizations apart and skips a steady product never heard', () => {
    const found = findQuiet(
      [heard('a', 60), heard('x', 60, 'org-2')],
      [rhythm('a', 5000, 24), rhythm('b', 5000, 24), rhythm('x', 5000, 24, 'org-2')],
      params,
      at,
    )
    expect(found.map((o) => [o.orgId, o.quiet.length, o.steady])).toEqual([
      [org, 1, 2],
      ['org-2', 1, 1],
    ])
  })

  it('counts the named products still silent since the signal opened', () => {
    const opened = minutesAgo(30)
    expect(stillQuiet(['a', 'b', 'c'], [heard('a', 10), heard('b', 40)], opened)).toBe(2)
  })
})
