import { describe, expect, it } from 'vitest'
import { stepEnd } from './exports'

const g = (at: string, rows: number) => ({ at: `2026-12-16 03:00:00.${at}`, rows })

describe('stepEnd', () => {
  it('takes whole inserts until the batch is full', () => {
    expect(stepEnd([g('001', 2_000), g('002', 2_000), g('003', 2_000)], 5_000)).toEqual({
      upto: '2026-12-16 03:00:00.002',
      rows: 4_000,
    })
  })

  it('always takes the first insert, even when it alone is bigger than a batch', () => {
    expect(stepEnd([g('001', 12_000), g('002', 1)], 5_000)).toEqual({
      upto: '2026-12-16 03:00:00.001',
      rows: 12_000,
    })
  })

  it('takes everything that fits', () => {
    expect(stepEnd([g('001', 1), g('002', 1)], 5_000)).toEqual({
      upto: '2026-12-16 03:00:00.002',
      rows: 2,
    })
  })
})
