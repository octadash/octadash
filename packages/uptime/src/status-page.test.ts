import { describe, expect, it } from 'vitest'
import { checkUrl } from './check'
import { readStatusPage, readsApi, STATUS_PROVIDERS } from './status-page'

const summary = (indicator: string, extra: Record<string, unknown> = {}) => ({
  page: { id: 'x', name: 'Example' },
  status: {
    indicator,
    description: indicator === 'none' ? 'All Systems Operational' : 'Partial System Outage',
  },
  components: [
    { name: 'API', status: indicator === 'none' ? 'operational' : 'partial_outage' },
    { name: 'Group', status: 'major_outage', group: true },
    { name: 'Dashboard', status: 'operational' },
  ],
  incidents: [
    {
      name: 'Elevated errors on the API',
      status: 'identified',
      impact: 'major',
      shortlink: 'https://stspg.io/x',
    },
    { name: 'Old', status: 'resolved', impact: 'minor' },
  ],
  ...extra,
})

describe('readStatusPage', () => {
  it('reads the indicator, open incidents and components that are not operational', () => {
    expect(readStatusPage(summary('major'))).toEqual({
      indicator: 'major',
      description: 'Partial System Outage',
      incidents: [
        {
          name: 'Elevated errors on the API',
          status: 'identified',
          impact: 'major',
          url: 'https://stspg.io/x',
        },
      ],
      components: [{ name: 'API', status: 'partial_outage' }],
    })
    expect(readStatusPage({ hello: 1 })).toBeNull()
    expect(readStatusPage(summary('weird'))?.indicator).toBe('minor')
  })

  it('lists summary addresses for the providers read from a page', () => {
    for (const p of STATUS_PROVIDERS.filter((p) => p.reads === 'page'))
      expect(p.url).toMatch(/^https:\/\/.+\/api\/v2\/summary\.json$/)
  })
})

describe('checkUrl with a status page', () => {
  const check = (body: unknown, status = 200) =>
    checkUrl('http://203.0.113.9/api/v2/summary.json', {
      kind: 'status',
      allowPrivate: true,
      fetch: (async () =>
        new Response(typeof body === 'string' ? body : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
    })

  it('is down only on a partial or full outage, and keeps what the provider said', async () => {
    const ok = await check(summary('none'))
    expect(ok.up).toBe(true)
    expect(ok.answer).toBeNull()
    const degraded = await check(summary('minor'))
    expect(degraded.up).toBe(true)
    expect(JSON.parse(degraded.answer?.body ?? '{}').indicator).toBe('minor')
    const outage = await check(summary('critical'))
    expect(outage.up).toBe(false)
    expect(outage.error).toBe('provider critical')
  })

  it('is down when the page is not a status page', async () => {
    expect((await check('<html>')).error).toBe('not a status page')
    expect((await check(summary('none'), 503)).up).toBe(false)
  })
})

describe('readsApi', () => {
  it('knows the providers watched by their API', () => {
    expect(readsApi('https://api.stripe.com/healthcheck')).toBe(true)
    expect(readsApi('https://status.openai.com/api/v2/summary.json')).toBe(false)
  })
})
