import type { ProductDataQuality } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { qualityFindings, type SourceQuality } from './quality'

const now = new Date('2026-12-16T12:00:00Z')
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)

const product = (over: Partial<ProductDataQuality> = {}): ProductDataQuality => ({
  projectId: 'p1',
  coverage: {
    pageview: { items: 100, last: hoursAgo(0.1) },
    event: { items: 100, last: hoursAgo(0.1) },
    error: { items: 0, last: hoursAgo(200) },
    log: { items: 0, last: null },
    span: { items: 0, last: null },
  },
  delay: {
    events: 1000,
    sentP50: 0.2,
    sentP95: 2,
    late: 0,
    future: 0,
    queueP50: 0.5,
    queueP95: 3,
  },
  duplicates: 0,
  sampled: 1,
  testData: [],
  missing: [],
  leftOut: [],
  ...over,
})
const source = (over: Partial<SourceQuality> = {}): SourceQuality => ({
  id: 's1',
  projectId: 'p1',
  name: 'Web',
  last: hoursAgo(0.1),
  invalid: 0,
  overRate: 0,
  overQuota: 0,
  ...over,
})

describe('data quality findings', () => {
  it('finds nothing in a healthy product, and errors going quiet is not a problem', () => {
    expect(qualityFindings([product()], [source()], now)).toEqual([])
  })

  it('points out each problem, the most serious first', () => {
    const found = qualityFindings(
      [
        product({
          coverage: {
            ...product().coverage,
            event: { items: 5, last: hoursAgo(30) },
          },
          delay: { ...product().delay, queueP95: 90, future: 12, late: 80 },
          duplicates: 15,
          testData: [{ where: 'host', value: 'localhost', items: 4 }],
          missing: [{ event: 'checkout', property: 'plan', before: 0.97, now: 0.01 }],
        }),
      ],
      [source({ invalid: 3, overRate: 2 }), source({ id: 's2', name: 'API', last: null })],
      now,
    )
    expect(found.map((f) => f.kind)).toEqual([
      'slow_queue',
      'missing_property',
      'refused',
      'kind_stopped',
      'test_data',
      'duplicates',
      'invalid',
      'clock_ahead',
      'late',
      'never_sent',
    ])
    expect(found.find((f) => f.kind === 'missing_property')?.values).toEqual({
      event: 'checkout',
      property: 'plan',
      before: 97,
      now: 1,
    })
    expect(found.find((f) => f.kind === 'duplicates')?.values).toEqual({ items: 15, percent: 1.5 })
  })

  it('leaves out a few copies or a few late events in a busy product', () => {
    const found = qualityFindings(
      [product({ duplicates: 9, delay: { ...product().delay, events: 100_000, late: 30 } })],
      [],
      now,
    )
    expect(found).toEqual([])
  })
})
