import { describe, expect, it } from 'vitest'
import { pageviewsDropped } from './alerts'

const at = new Date('2026-11-28T12:00:00Z')
const daysAgo = (d: number) => new Date(at.getTime() - d * 86_400_000)
const params = { drop: 30, views: 100 }
// 200 page views a day and 1,000 server requests a day, for a week.
const usual = {
  pageviews: { last24h: 200, lastWeek: 1400 },
  oldest: daysAgo(8),
  spans: { last24h: 1000, lastWeek: 7000 },
  logs: null,
}

describe('pageviewsDropped', () => {
  it('raises when page views fall and the server keeps its pace', () => {
    expect(
      pageviewsDropped({ ...usual, pageviews: { last24h: 120, lastWeek: 1400 } }, at, params),
    ).toEqual({ expected: 200, percent: -40, server: 'spans', serverPercent: 0, dropped: true })
    expect(
      pageviewsDropped({ ...usual, pageviews: { last24h: 141, lastWeek: 1400 } }, at, params)
        .dropped,
    ).toBe(false)
  })

  it('stays quiet when the server fell too: fewer people came', () => {
    const quiet = {
      ...usual,
      pageviews: { last24h: 120, lastWeek: 1400 },
      spans: { last24h: 600, lastWeek: 7000 },
    }
    expect(pageviewsDropped(quiet, at, params)).toMatchObject({
      serverPercent: -40,
      dropped: false,
    })
  })

  it('uses log lines when there are no server spans', () => {
    const logs = {
      ...usual,
      pageviews: { last24h: 100, lastWeek: 1400 },
      spans: null,
      logs: { last24h: 5000, lastWeek: 35000 },
    }
    expect(pageviewsDropped(logs, at, params)).toMatchObject({ server: 'logs', dropped: true })
  })

  it('needs a server signal, a week of page views and enough of them', () => {
    const fell = { last24h: 50, lastWeek: 1400 }
    expect(pageviewsDropped({ ...usual, pageviews: fell, spans: null }, at, params).dropped).toBe(
      false,
    )
    expect(
      pageviewsDropped({ ...usual, pageviews: fell, oldest: daysAgo(5) }, at, params).dropped,
    ).toBe(false)
    expect(
      pageviewsDropped({ ...usual, pageviews: { last24h: 10, lastWeek: 350 } }, at, params).dropped,
    ).toBe(false)
  })
})
