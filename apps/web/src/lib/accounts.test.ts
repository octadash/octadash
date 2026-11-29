import { describe, expect, it } from 'vitest'
import { partsOf } from './accounts'

const form = (entries: [string, string][]) => {
  const data = new FormData()
  for (const [k, v] of entries) data.append(k, v)
  return data
}

describe('partsOf', () => {
  const products = new Set(['p1', 'p2', 'p3'])

  it('gives each product the rows marked with it and the rest to the ticked ones', () => {
    const parts = partsOf(
      form([
        ['owner:proj_a', 'p1'],
        ['owner:proj_a/key_1', 'p2'],
        ['owner:proj_b', ''],
        ['owner:proj_c', 'p1'],
        ['rest', 'p2'],
        ['rest', 'p3'],
        ['split', 'traffic'],
      ]),
      products,
    )
    expect(parts.split).toBe('traffic')
    expect(parts.shares).toEqual([
      { projectId: 'p1', tags: ['proj_a', 'proj_c'], rest: false, percent: null },
      { projectId: 'p2', tags: ['proj_a/key_1'], rest: true, percent: null },
      { projectId: 'p3', tags: [], rest: true, percent: null },
    ])
  })

  it('keeps percents only for the percent split and drops unknown products', () => {
    const parts = partsOf(
      form([
        ['owner:proj_a', 'other-org'],
        ['rest', 'p1'],
        ['rest', 'nope'],
        ['split', 'percent'],
        ['percent:p1', '62,5'],
      ]),
      products,
    )
    expect(parts.shares).toEqual([{ projectId: 'p1', tags: [], rest: true, percent: 62.5 }])
    expect(partsOf(form([['split', 'bogus']]), products)).toEqual({ split: 'equal', shares: [] })
  })
})
