import { describe, expect, it } from 'vitest'
import { bucketTimes } from './buckets'

const iso = (dates: Date[]) => dates.map((d) => d.toISOString())

describe('bucketTimes', () => {
  it('cuts days at local midnight, daylight saving time included', () => {
    expect(
      iso(
        bucketTimes(
          {
            from: new Date('2026-10-31T12:00:00Z'),
            to: new Date('2026-11-02T12:00:00Z'),
            timeZone: 'America/New_York',
          },
          'day',
        ),
      ),
    ).toEqual(['2026-10-31T04:00:00.000Z', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'])
  })

  it('starts hours on the local hour, half-hour zones included', () => {
    expect(
      iso(
        bucketTimes(
          {
            from: new Date('2026-12-16T10:10:00Z'),
            to: new Date('2026-12-16T12:00:00Z'),
            timeZone: 'Asia/Kolkata',
          },
          'hour',
        ),
      ),
    ).toEqual(['2026-12-16T09:30:00.000Z', '2026-12-16T10:30:00.000Z', '2026-12-16T11:30:00.000Z'])
  })

  it('leaves out the end and returns nothing for an empty period', () => {
    const at = new Date('2026-12-16T03:00:00Z')
    expect(bucketTimes({ from: at, to: at, timeZone: 'America/Sao_Paulo' }, 'day')).toEqual([])
    expect(
      iso(
        bucketTimes(
          { from: at, to: new Date('2026-12-17T03:00:00Z'), timeZone: 'America/Sao_Paulo' },
          'day',
        ),
      ),
    ).toEqual(['2026-12-16T03:00:00.000Z'])
  })
})
