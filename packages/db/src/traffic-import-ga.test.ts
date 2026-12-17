import { describe, expect, it } from 'vitest'
import { gaDay, gaPropertyId, gaRows, gaValue } from './traffic-import-ga'

describe('Google Analytics import', () => {
  it('reads property ids however they are pasted', () => {
    expect(gaPropertyId('123456789')).toBe('123456789')
    expect(gaPropertyId('properties/123456789')).toBe('123456789')
    expect(
      gaPropertyId(
        'https://analytics.google.com/analytics/web/#/p123456789/reports/intelligenthome',
      ),
    ).toBe('123456789')
    expect(gaPropertyId('G-ABC123')).toBeNull()
  })

  it('reads days and empties placeholders', () => {
    expect(gaDay('20240301')).toBe('2024-03-01')
    expect(gaDay('2024')).toBeNull()
    expect(gaValue('(not set)')).toBe('')
    expect(gaValue('/pricing')).toBe('/pricing')
  })

  it('turns reports into the rows Traffic reads', () => {
    const rows = gaRows({
      total: [{ dimensions: ['20240301'], metrics: [10, 30, 12, 8, 60] }],
      entry: [{ dimensions: ['20240301', '/'], metrics: [6, 20, 7, 5, 90] }],
      source: [
        { dimensions: ['20240301', 'google', 'organic', '(organic)'], metrics: [4, 9, 5, 3, 30] },
        { dimensions: ['20240301', 'newsletter', 'email', 'march'], metrics: [2, 3, 2, 1, 10] },
        { dimensions: ['20240301', '(direct)', '(none)', '(direct)'], metrics: [3, 5, 3, 1, 5] },
      ],
      os: [{ dimensions: ['20240301', 'Macintosh'], metrics: [5, 15] }],
      country: [{ dimensions: ['20240301', 'BR'], metrics: [9, 25] }],
      event: [
        { dimensions: ['20240301', 'page_view'], metrics: [10, 30] },
        { dimensions: ['20240301', 'signup'], metrics: [2, 2] },
      ],
    })
    const total = rows.find((r) => r.kind === 'total')
    expect(total).toMatchObject({
      day: '2024-03-01',
      visitors: 10,
      pageviews: 30,
      visits: 12,
      bounces: 4,
      duration: 720,
      events: 2,
    })
    expect(rows.find((r) => r.kind === 'entry')).toMatchObject({
      value: '/',
      visits: 7,
      bounces: 2,
    })
    const sources = rows.filter((r) => r.kind === 'source')
    expect(sources[0]).toMatchObject({ referrer_host: 'google.com', utm_source: '' })
    expect(sources[1]).toMatchObject({
      referrer_host: 'newsletter',
      utm_source: 'newsletter',
      utm_medium: 'email',
      utm_campaign: 'march',
    })
    expect(sources[2]).toMatchObject({ referrer_host: '', utm_source: '' })
    expect(rows.find((r) => r.kind === 'os')?.value).toBe('macOS')
    expect(rows.filter((r) => r.kind === 'event').map((r) => r.value)).toEqual(['signup'])
  })
})
