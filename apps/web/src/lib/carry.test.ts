import { describe, expect, it } from 'vitest'
import { switchHref, withPeriod } from './carry'

const search = (query: string) => new URLSearchParams(query)

describe('withPeriod', () => {
  it('takes the period along, and nothing else', () => {
    expect(withPeriod('/p/lumen', search('period=30d&q=x'))).toBe('/p/lumen?period=30d')
    expect(withPeriod('/p/lumen', search('from=2026-11-01&to=2026-11-15'))).toBe(
      '/p/lumen?from=2026-11-01&to=2026-11-15',
    )
    expect(withPeriod('/p/lumen', search(''))).toBe('/p/lumen')
  })

  it("keeps the link's own query, period and anchor", () => {
    expect(withPeriod('/all/money?metric=mrr', search('period=7d'))).toBe(
      '/all/money?metric=mrr&period=7d',
    )
    expect(withPeriod('/all/logs?period=24h', search('from=2026-11-01&to=2026-11-15'))).toBe(
      '/all/logs?period=24h',
    )
    expect(withPeriod('#timeline', search('period=7d'))).toBe('#timeline')
  })
})

describe('switchHref', () => {
  it('keeps the area and the period', () => {
    expect(switchHref('/p/lumen', '/p/kitebox', search('period=30d'))).toBe('/p/lumen?period=30d')
    expect(switchHref('/g/main', '/p/kitebox/uptime', search('period=today'))).toBe(
      '/g/main/uptime?period=today',
    )
    expect(switchHref('/all', '/p/kitebox/errors', search(''))).toBe('/all/errors')
  })

  it('keeps filters that mean the same in every product, not those of one product', () => {
    const errors = 'period=7d&tab=resolved&sort=newest&source=abc&release=1.2.0&show=100'
    expect(switchHref('/p/lumen', '/p/kitebox/errors', search(errors))).toBe(
      '/p/lumen/errors?period=7d&tab=resolved&sort=newest',
    )
    const traffic = 'metric=pageviews&f=country:BR&f=page:/pricing&f=product:kitebox'
    expect(switchHref('/p/lumen', '/all/traffic', search(traffic))).toBe(
      '/p/lumen/traffic?metric=pageviews&f=country%3ABR',
    )
    expect(switchHref('/p/lumen', '/p/kitebox/logs', search('q=level:error&live=0'))).toBe(
      '/p/lumen/logs?q=level%3Aerror&live=0',
    )
    expect(switchHref('/p/lumen', '/p/kitebox/logs', search('q=pattern:123'))).toBe('/p/lumen/logs')
  })

  it('keeps only the period from a page inside the area', () => {
    expect(
      switchHref('/p/lumen', '/p/kitebox/logs/metrics', search('period=7d&q=cpu&view=patterns')),
    ).toBe('/p/lumen/logs?period=7d')
  })
})
