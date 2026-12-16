import { describe, expect, it } from 'vitest'
import { checkUrl } from './check'
import { partLabel, readStatusPage, readsApi, STATUS_PROVIDERS, statusDown } from './status-page'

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
    expect(readStatusPage(summary('major'))).toMatchObject({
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

  it('lists the JSON address of each provider', () => {
    for (const p of STATUS_PROVIDERS)
      expect(p.url).toMatch(/^https:\/\/.+\/(api\/v2\/summary|config)\.json$/)
    expect(new Set(STATUS_PROVIDERS.map((p) => p.key)).size).toBe(STATUS_PROVIDERS.length)
  })

  it('lists every part with its group', () => {
    const read = readStatusPage(
      summary('none', {
        components: [
          { id: 'g', name: 'Payments', status: 'operational', group: true },
          { id: 'a', name: 'API', status: 'operational', group_id: 'g' },
          { id: 'b', name: 'Dashboard', status: 'degraded_performance', group_id: null },
        ],
      }),
    )
    expect(read?.parts).toEqual([
      { name: 'API', group: 'Payments', status: 'operational' },
      { name: 'Dashboard', group: null, status: 'degraded_performance' },
    ])
    expect(read?.parts.map(partLabel)).toEqual(['Payments › API', 'Dashboard'])
  })

  it('reads a Datadog status page', () => {
    const read = readStatusPage({
      pageType: 'public',
      description: 'Status of the API',
      components: [
        {
          name: 'API - Gateway',
          components: [
            { name: 'Chat', status: 'partial_outage' },
            { name: 'Image', status: 'operational' },
          ],
        },
        { name: 'Web', status: 'operational' },
      ],
      incidents: [
        { title: 'Errors on chat', currentStatus: 'investigating', resolved: false },
        { title: 'Old', currentStatus: 'resolved', resolved: true },
      ],
      maintenances: [],
    })
    expect(read?.indicator).toBe('major')
    expect(read?.parts.map(partLabel)).toEqual([
      'API - Gateway › Chat',
      'API - Gateway › Image',
      'Web',
    ])
    expect(read?.incidents.map((i) => i.name)).toEqual(['Errors on chat'])
    expect(read?.components).toEqual([{ name: 'Chat', status: 'partial_outage' }])
  })
})

describe('statusDown', () => {
  const page = (chat: string, image: string) =>
    readStatusPage({
      pageType: 'public',
      components: [
        {
          name: 'API',
          components: [
            { name: 'Chat', status: chat },
            { name: 'Image', status: image },
          ],
        },
      ],
    })
  it('looks at the whole page, or only at the parts chosen', () => {
    const imageDown = page('operational', 'major_outage')
    if (!imageDown) throw new Error('not read')
    expect(statusDown(imageDown)).toBe(true)
    expect(statusDown(imageDown, ['API › Chat'])).toBe(false)
    expect(statusDown(imageDown, ['API › Image'])).toBe(true)
    // A bare name matches too, and a part no longer listed counts as up.
    expect(statusDown(imageDown, ['Image'])).toBe(true)
    expect(statusDown(imageDown, ['Gone'])).toBe(false)
    const slow = page('degraded_performance', 'operational')
    if (!slow) throw new Error('not read')
    expect(statusDown(slow, ['API › Chat'])).toBe(false)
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

  it('with parts chosen, is down only for those', async () => {
    const body = summary('major')
    const fetch = (async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof globalThis.fetch
    const at = (parts: string[]) =>
      checkUrl('http://203.0.113.9/api/v2/summary.json', {
        kind: 'status',
        allowPrivate: true,
        fetch,
        statusParts: parts,
      })
    const dashboard = await at(['Dashboard'])
    expect(dashboard.up).toBe(true)
    expect(dashboard.answer).toBeNull()
    const api = await at(['API'])
    expect(api.up).toBe(false)
    expect(api.error).toBe('provider part API')
    expect(JSON.parse(api.answer?.body ?? '{}').components).toEqual([
      { name: 'API', status: 'partial_outage' },
    ])
  })

  it('is down when the page is not a status page', async () => {
    expect((await check('<html>')).error).toBe('not a status page')
    expect((await check(summary('none'), 503)).up).toBe(false)
  })
})

describe('readsApi', () => {
  it('keeps the Stripe API monitors made before Stripe was read from its page', () => {
    expect(readsApi('https://api.stripe.com/healthcheck')).toBe(true)
    expect(readsApi('https://www.stripestatus.com/api/v2/summary.json')).toBe(false)
    expect(readsApi('https://status.openai.com/api/v2/summary.json')).toBe(false)
  })
})
