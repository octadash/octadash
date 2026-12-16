import { gzipSync } from 'node:zlib'
import { MemoryHeartbeats, MemorySalts, MemorySink, MemorySurveyAudience } from '@octadash/queue'
import { describe, expect, it } from 'vitest'
import { createApp, MAX_BODY_BYTES } from './app'
import { staticResolver } from './keys'
import { personId } from './privacy'

const KEY = 'a'.repeat(32)
const PERSISTENT = 'd'.repeat(32)
const SERVER = 'e'.repeat(32)
const CLICKS = 'f'.repeat(32)
const SURVEYS = '9'.repeat(32)
const NPS = {
  id: '00000000-0000-4000-8000-0000000000e1',
  kind: 'nps' as const,
  question: 'How likely are you to recommend us?',
  after_days: 7,
  options: [],
  page: null,
}
const PRICING = {
  ...NPS,
  id: '00000000-0000-4000-8000-0000000000e2',
  kind: 'choice' as const,
  question: 'What stopped you?',
  options: ['Price', 'Features'],
  page: '/pricing*',
}
const PAYING = { ...NPS, id: '00000000-0000-4000-8000-0000000000e3', segment: 'seg-1' }
const TARGETED = '8'.repeat(32)
const PRICING_ONLY = '7'.repeat(32)
const TOKEN = 'T'.repeat(32)
const MONITOR = '00000000-0000-4000-8000-0000000000c1'
const scope = {
  org_id: '00000000-0000-4000-8000-00000000000a',
  project_id: '00000000-0000-4000-8000-0000000000b1',
  source_id: '00000000-0000-4000-8000-0000000000c1',
  visitor_mode: 'daily' as const,
}

function setup() {
  const sink = new MemorySink()
  const pings = new MemoryHeartbeats()
  const audience = new MemorySurveyAudience()
  audience.lists.set(PAYING.id, new Set([personId(scope.project_id, 'user-42')]))
  const app = createApp({
    sink,
    keys: staticResolver({
      [KEY]: scope,
      [PERSISTENT]: { ...scope, visitor_mode: 'persistent' },
      [SERVER]: { ...scope, platform: 'node' },
      [CLICKS]: { ...scope, click_capture: true },
      [SURVEYS]: { ...scope, surveys: [NPS] },
      [TARGETED]: { ...scope, surveys: [NPS, PRICING, PAYING] },
      [PRICING_ONLY]: { ...scope, surveys: [PRICING] },
    }),
    heartbeats: {
      resolver: { resolve: async (token) => (token === TOKEN ? MONITOR : null) },
      store: pings,
    },
    salts: new MemorySalts(),
    surveyAudience: audience,
    now: () => 1_795_000_000_000,
  })
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.request('/o/v1/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  return { app, sink, pings, post }
}

describe('ingest app', () => {
  it('answers the health check without a database', async () => {
    const res = await setup().app.request('/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'ok', service: 'ingest' })
  })

  it('serves the browser script', async () => {
    const res = await setup().app.request('/o/v1/script.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('javascript')
    const body = await res.text()
    expect(body).toContain('$pageview')
    expect(body.length).toBeLessThan(18_000)
  })

  it('serves the script, events and errors at a neutral path of six characters', async () => {
    const { app, sink } = setup()
    const script = await app.request('/k3x9qa/l.js')
    expect(script.status).toBe(200)
    expect(await script.text()).toContain('$pageview')
    expect((await app.request('/k3x9qa7/l.js')).status).toBe(404)
    expect((await app.request('/3kx9qa/l.js')).status).toBe(404)
    const events = await app.request('/k3x9qa/v', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ key: KEY, events: [{ event: '$pageview', properties: {} }] }),
    })
    expect(events.status).toBe(202)
    expect(sink.batches.some((b) => b.kind === 'events')).toBe(true)
    const errors = await app.request('/k3x9qa/x', {
      method: 'POST',
      body: JSON.stringify({
        key: KEY,
        events: [{ exception: { values: [{ type: 'Error', value: 'boom' }] } }],
      }),
    })
    expect(errors.status).toBe(200)
    expect(await errors.json()).toEqual({ accepted: 1 })
  })

  it("takes the browser script's console lines as masked log lines of its session", async () => {
    const { app, sink } = setup()
    const res = await app.request('/k3x9qa/v', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        origin: 'https://pagebird.com',
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
      },
      body: JSON.stringify({
        key: KEY,
        session_id: 'ab'.repeat(16),
        logs: [
          {
            timestamp: 1_795_000_000_000,
            level: 'error',
            message: 'Payment failed for ana@pagebird.com',
            attributes: { 'url.path': '/checkout', 'octadash.view_id': 'v1' },
          },
          { level: 'warn', message: 'Slow answer' },
        ],
      }),
    })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: 2 })
    expect(sink.batches.map((b) => b.kind)).toEqual(['logs'])
    const [error, warning] = (sink.batches[0]?.rows ?? []) as {
      level: string
      service: string
      scope: string
      body: string
      timestamp: string
      attributes: Record<string, string>
    }[]
    expect(error).toMatchObject({
      level: 'error',
      service: 'browser',
      scope: 'octadash.browser.console',
      timestamp: '2026-11-18 11:06:40.000000000',
    })
    expect(error?.body).not.toContain('ana@pagebird.com')
    expect(error?.attributes).toMatchObject({
      'session.id': 'ab'.repeat(16),
      'url.path': '/checkout',
      'octadash.view_id': 'v1',
      'browser.name': 'Chrome',
      'os.name': 'Windows',
    })
    expect(error?.attributes['octadash.visitor']).toMatch(/\w{8,}/)
    expect(warning?.level).toBe('warn')
    // Events and lines may come apart; a body with neither is refused.
    expect(
      (
        await app.request('/o/v1/events', {
          method: 'POST',
          body: JSON.stringify({ key: KEY, logs: [] }),
        })
      ).status,
    ).toBe(400)
  })

  it('counts a request refused as invalid for its source once its key was read', async () => {
    const invalid: string[] = []
    const app = createApp({
      sink: new MemorySink(),
      keys: staticResolver({ [KEY]: scope }),
      heartbeats: { resolver: { resolve: async () => null }, store: new MemoryHeartbeats() },
      salts: new MemorySalts(),
      gate: {
        admit: async () => null,
        leftOut: () => {},
        invalid: (s) => {
          invalid.push(s.source_id ?? '')
        },
      },
      now: () => 1_795_000_000_000,
    })
    const post = (body: string) =>
      app.request('/o/v1/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-octadash-key': KEY },
        body,
      })
    expect((await post(JSON.stringify({ events: 'nope' }))).status).toBe(400)
    expect(invalid).toEqual([scope.source_id])
    const inBody = await app.request('/o/v1/events', {
      method: 'POST',
      body: JSON.stringify({ key: KEY, events: 'nope' }),
    })
    expect(inBody.status).toBe(400)
    expect(invalid).toHaveLength(2)
    await app.request('/o/v1/events', { method: 'POST', body: '{' })
    expect(invalid).toHaveLength(2)
    expect((await post(JSON.stringify({ events: [{ event: 'ok' }] }))).status).toBe(202)
    expect(invalid).toHaveLength(2)
  })

  it('counts clicks where the product captures them, keeps them in received elsewhere, and tells the script', async () => {
    const { sink, post } = setup()
    const events = [
      { event: '$pageview', properties: { $current_url: 'https://pagebird.com/' } },
      { event: '$autocapture', properties: { $el_text: 'Buy', $selector: 'button#buy' } },
      { event: '$rageclick', properties: { $selector: 'p' } },
    ]
    const off = await post({ key: KEY, events })
    expect(off.status).toBe(202)
    expect(await off.json()).toEqual({ accepted: 3 })
    const offRows = sink.batches.flatMap((b) => (b.kind === 'events' ? b.rows : [])) as {
      event: string
    }[]
    expect(offRows.map((r) => r.event)).toEqual(['$pageview'])
    const kept = sink.batches.flatMap((b) => (b.kind === 'received' ? b.rows : [])) as {
      kind: string
    }[]
    expect(kept.map((r) => r.kind)).toEqual(['octadash.$autocapture', 'octadash.$rageclick'])

    const on = await post({ key: CLICKS, events })
    expect(await on.json()).toEqual({ accepted: 3, clicks: true })
    const onRows = sink.batches.flatMap((b) => (b.kind === 'events' ? b.rows : [])) as {
      event: string
    }[]
    expect(onRows.map((r) => r.event)).toEqual([
      '$pageview',
      '$pageview',
      '$autocapture',
      '$rageclick',
    ])
  })

  it('lists active surveys in the answer, serves the survey script and masks what people typed', async () => {
    const { app, sink, post } = setup()
    const page = [{ event: '$pageview', properties: { $current_url: 'https://pagebird.com/' } }]
    expect(await (await post({ key: KEY, events: page })).json()).toEqual({ accepted: 1 })
    expect(await (await post({ key: SURVEYS, events: page })).json()).toEqual({
      accepted: 1,
      surveys: [NPS],
    })
    for (const path of ['/o/v1/survey.js', '/k3x9qa/q.js']) {
      const res = await app.request(path)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('javascript')
      expect(await res.text()).toContain('survey sent')
    }
    await post({
      key: SURVEYS,
      events: [
        {
          event: 'survey sent',
          properties: {
            $survey_id: NPS.id,
            $survey_response: 4,
            $survey_response_1: 'Write me at ana@pagebird.com',
          },
        },
      ],
    })
    const sent = sink.batches
      .flatMap((b) => (b.kind === 'events' ? b.rows : []))
      .find((r) => (r as { event: string }).event === 'survey sent') as { properties: string }
    expect(JSON.parse(sent.properties)).toMatchObject({
      $survey_id: NPS.id,
      $survey_response: 4,
      $survey_response_1: 'Write me at [email]',
    })
  })

  it('answers only the surveys for the page and the segments the person is in', async () => {
    const { post } = setup()
    const at = (path: string, distinct_id?: string) => ({
      key: TARGETED,
      events: [
        {
          event: '$pageview',
          distinct_id,
          properties: { $current_url: `https://pagebird.com${path}` },
        },
      ],
    })
    const ids = async (body: unknown) =>
      ((await (await post(body)).json()) as { surveys: { id: string }[] }).surveys.map((s) => s.id)
    expect(await ids(at('/'))).toEqual([NPS.id])
    expect(await ids(at('/pricing/team'))).toEqual([NPS.id, PRICING.id])
    expect(await ids(at('/', 'user-7'))).toEqual([NPS.id])
    expect(await ids(at('/', 'user-42'))).toEqual([NPS.id, PAYING.id])
    // The segment id never reaches the page.
    const answer = (await (await post(at('/', 'user-42'))).json()) as { surveys: object[] }
    expect(answer.surveys.every((s) => !('segment' in s))).toBe(true)
    // Without a page address, the page does not narrow the list.
    expect(await ids({ key: TARGETED, events: [{ event: 'signup' }] })).toEqual([
      NPS.id,
      PRICING.id,
    ])
    // A page with none of them still gets a list, so the script puts away the last page's.
    expect(await ids({ ...at('/'), key: PRICING_ONLY })).toEqual([])
  })

  it('allows cross-origin calls from SDKs', async () => {
    const res = await setup().app.request('/health', {
      headers: { origin: 'https://pagebird.com.br' },
    })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('records heartbeat pings by GET and POST, and refuses unknown tokens', async () => {
    const { app, pings } = setup()
    expect((await app.request(`/hb/${TOKEN}`)).status).toBe(200)
    expect((await app.request(`/hb/${TOKEN}`, { method: 'POST', body: 'x' })).status).toBe(200)
    expect(pings.pings.get(MONITOR)).toBe(1_795_000_000_000)
    expect((await app.request(`/hb/${'U'.repeat(32)}`)).status).toBe(404)
    expect(pings.pings.size).toBe(1)
  })

  it('keeps what a job posts with its ping as its output, masked, the end of a long one', async () => {
    const { app, pings } = setup()
    await app.request(`/hb/${TOKEN}`, { method: 'POST', body: 'backup ok for ana@shop.example' })
    expect(pings.outputs.get(MONITOR)).toMatchObject({
      output: 'backup ok for [email]',
      failed: false,
    })
    await app.request(`/hb/${TOKEN}/fail`, {
      method: 'POST',
      body: `${'x'.repeat(100_010)}disk full`,
    })
    const failed = pings.outputs.get(MONITOR)
    expect(failed?.failed).toBe(true)
    expect(failed?.output.startsWith('[Octadash: first 19 characters not kept]')).toBe(true)
    expect(failed?.output.endsWith('disk full')).toBe(true)
  })

  it('records a failure reported on /fail, under both addresses', async () => {
    const { app, pings } = setup()
    expect((await app.request(`/o/v1/hb/${TOKEN}`)).status).toBe(200)
    expect((await app.request(`/o/v1/hb/${TOKEN}/fail`, { method: 'POST' })).status).toBe(200)
    expect(pings.failures.get(MONITOR)).toBe(1_795_000_000_000)
    expect((await app.request(`/hb/${'U'.repeat(32)}/fail`)).status).toBe(404)
  })

  it('marks a run start on /start without counting it as a ping', async () => {
    const { app, pings } = setup()
    expect((await app.request(`/o/v1/hb/${TOKEN}/start`)).status).toBe(200)
    expect(pings.starts.get(MONITOR)).toBe(1_795_000_000_000)
    expect(pings.pings.size).toBe(0)
    expect(pings.failures.size).toBe(0)
    expect((await app.request(`/hb/${'U'.repeat(32)}/start`)).status).toBe(404)
  })

  it('takes an exit code: 0 is a ping, anything else a failure that names the code', async () => {
    const { app, pings } = setup()
    expect((await app.request(`/hb/${TOKEN}/0`)).status).toBe(200)
    expect(pings.pings.get(MONITOR)).toBe(1_795_000_000_000)
    expect(pings.failures.size).toBe(0)
    expect(
      (await app.request(`/hb/${TOKEN}/2`, { method: 'POST', body: 'disk full' })).status,
    ).toBe(200)
    expect(pings.failures.get(MONITOR)).toBe(1_795_000_000_000)
    expect(pings.outputs.get(MONITOR)).toMatchObject({
      output: '[exit code 2]\ndisk full',
      failed: true,
    })
    expect((await app.request(`/hb/${TOKEN}/256`)).status).toBe(400)
  })

  it('returns JSON 404 for unknown routes', async () => {
    const res = await setup().app.request('/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })
})

describe('POST /o/v1/events', () => {
  it('queues the batch and answers 202 at once', async () => {
    const { sink, post } = setup()
    const res = await post(
      {
        events: [
          {
            event: 'pageview',
            timestamp: '2026-11-18T10:00:00.000Z',
            distinct_id: 'u1',
            properties: { path: '/' },
          },
          { event: 'signup.completed' },
        ],
      },
      { 'x-octadash-key': KEY },
    )
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ accepted: 2 })
    expect(sink.batches).toHaveLength(1)
    expect(sink.batches[0]?.kind).toBe('events')
    expect(sink.batches[0]?.rows[0]).toMatchObject({
      org_id: scope.org_id,
      project_id: scope.project_id,
      source_id: scope.source_id,
      event: 'pageview',
      timestamp: '2026-11-18 10:00:00.000',
      distinct_id: personId(scope.project_id, 'u1'),
      session_id: '',
      properties: '{"path":"/"}',
    })
    expect(sink.batches[0]?.rows[1]).toMatchObject({ event: 'signup.completed', properties: '{}' })
  })

  it('reads page, origin of the visit, browser and country, and hashes the visitor', async () => {
    const { sink, post } = setup()
    const browser = {
      'x-octadash-key': KEY,
      origin: 'https://www.pagebird.com.br',
      'x-forwarded-for': '203.0.113.7, 10.0.0.1',
      'cf-ipcountry': 'br',
      'user-agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    }
    const pageview = {
      event: '$pageview',
      properties: {
        $current_url: 'https://www.pagebird.com.br/precos?utm_source=Instagram&utm_medium=social',
        $referrer: 'https://l.instagram.com/',
      },
    }
    await post({ events: [pageview] }, browser)
    await post({ events: [pageview] }, browser)
    await post({ events: [pageview] }, { ...browser, 'x-forwarded-for': '198.51.100.9' })
    await post({ events: [{ event: 'signup.completed' }] }, { 'x-octadash-key': KEY })
    const rows = sink.batches.map((batch) => batch.rows[0] as Record<string, unknown>)
    expect(rows[0]).toMatchObject({
      path: '/precos',
      host: 'pagebird.com.br',
      referrer_host: 'l.instagram.com',
      utm_source: 'instagram',
      utm_medium: 'social',
      browser: 'Safari',
      os: 'iOS',
      device: 'mobile',
      country: 'BR',
      is_bot: 0,
    })
    expect(rows[0]?.visitor_id).toMatch(/^[0-9a-f]{32}$/)
    expect(rows[1]?.visitor_id).toBe(rows[0]?.visitor_id)
    expect(rows[2]?.visitor_id).not.toBe(rows[0]?.visitor_id)
    // A server call without $ip speaks for nobody.
    expect(rows[3]).toMatchObject({ visitor_id: '', browser: '', path: '' })
  })

  it('takes events from HTTP libraries and app clients, and their page views as bots', async () => {
    const { sink, post } = setup()
    const as = (ua: string) => ({ 'x-octadash-key': KEY, 'user-agent': ua })
    await post({ events: [{ event: 'signed_up' }] }, as('python-requests/2.32.3'))
    await post({ events: [{ event: 'opened_app' }] }, as('okhttp/4.12.0'))
    await post(
      { events: [{ event: 'opened_app' }] },
      as('Fieldnote/1.4 CFNetwork/1568.100.1 Darwin/24.0.0'),
    )
    await post(
      { events: [{ event: '$pageview', properties: { $user_agent: 'curl/8.7.1' } }] },
      as('posthog-node/5.0'),
    )
    await post(
      { events: [{ event: 'opened_app', properties: { $os: 'iOS', $device_type: 'Mobile' } }] },
      as('posthog-ios/3.0'),
    )
    const rows = sink.batches.map((batch) => batch.rows[0] as Record<string, unknown>)
    expect(rows.map((r) => [r.is_bot, r.os, r.device])).toEqual([
      [0, '', ''],
      [0, 'Android', 'mobile'],
      [0, 'iOS', 'mobile'],
      [1, '', 'desktop'],
      [0, 'iOS', 'mobile'],
    ])
  })

  it('says where each action came from, as sent or as the sender shows', async () => {
    const { sink, post } = setup()
    const clientOf = async (body: unknown, headers: Record<string, string>) => {
      await post(body, headers)
      const row = sink.batches.at(-1)?.rows[0] as { properties: string }
      const { client, $client_inferred } = JSON.parse(row.properties)
      return [client, $client_inferred ?? false]
    }
    const one = (properties: Record<string, unknown> = {}) => ({
      events: [{ event: 'note_saved', properties }],
    })
    const browser = { 'x-octadash-key': KEY, 'user-agent': 'Mozilla/5.0 Firefox/140.0' }
    expect(await clientOf(one({ client: 'iOS' }), { 'x-octadash-key': SERVER })).toEqual([
      'ios',
      false,
    ])
    expect(await clientOf(one(), { 'x-octadash-key': SERVER })).toEqual(['api', true])
    expect(await clientOf(one(), { ...browser, origin: 'https://pagebird.com' })).toEqual([
      'web',
      true,
    ])
    expect(await clientOf(one(), { ...browser, origin: 'chrome-extension://abcdef' })).toEqual([
      'extension',
      true,
    ])
    // A server of a source with no platform says nothing.
    expect(await clientOf(one(), { 'x-octadash-key': KEY })).toEqual([undefined, false])
  })

  it('reads an app screen as a view and its install id as the visitor of the day', async () => {
    const { sink, post } = setup()
    const app = { 'x-octadash-key': KEY, 'user-agent': 'okhttp/4.12.0' }
    const screen = (id: string, name: string) => ({
      events: [
        {
          event: '$screen',
          session_id: 's1',
          properties: {
            $screen_name: name,
            $app_namespace: 'com.Example.App',
            $visitor_id: id,
            $os: 'Android',
            $device_type: 'mobile',
          },
        },
      ],
    })
    await post(screen('a'.repeat(32), 'Home'), app)
    await post(screen('a'.repeat(32), '/settings'), app)
    await post(screen('b'.repeat(32), 'Home'), app)
    const rows = sink.batches.map((batch) => batch.rows[0] as Record<string, unknown>)
    expect(rows[0]).toMatchObject({
      event: '$screen',
      path: 'Home',
      host: 'com.example.app',
      session_id: 's1',
      os: 'Android',
      device: 'mobile',
      is_bot: 0,
    })
    expect(rows[1]?.path).toBe('/settings')
    expect(rows[0]?.visitor_id).toMatch(/^[0-9a-f]{32}$/)
    expect(rows[1]?.visitor_id).toBe(rows[0]?.visitor_id)
    expect(rows[2]?.visitor_id).not.toBe(rows[0]?.visitor_id)
    // The install id itself is never stored.
    expect(rows[0]?.visitor_id).not.toBe('a'.repeat(32))
  })

  it('counts a returning visitor by the browser id only where the source allows it', async () => {
    const { sink, post } = setup()
    const browser = { origin: 'https://pagebird.com.br', 'user-agent': 'Mozilla/5.0 Firefox/140.0' }
    const pageview = (id: string) => ({
      events: [
        {
          event: '$pageview',
          properties: { $visitor_id: id, $current_url: 'https://pagebird.com.br/' },
        },
      ],
    })
    const id = 'c'.repeat(32)
    await post(pageview(id), {
      ...browser,
      'x-octadash-key': PERSISTENT,
      'x-forwarded-for': '203.0.113.7',
    })
    await post(pageview(id), {
      ...browser,
      'x-octadash-key': PERSISTENT,
      'x-forwarded-for': '198.51.100.9',
    })
    await post(pageview('not-an-id'), {
      ...browser,
      'x-octadash-key': PERSISTENT,
      'x-forwarded-for': '198.51.100.9',
    })
    await post(pageview(id), {
      ...browser,
      'x-octadash-key': KEY,
      'x-forwarded-for': '198.51.100.9',
    })
    const rows = sink.batches.map((batch) => batch.rows[0] as Record<string, unknown>)
    // Same browser id from two addresses: one visitor, and not the id as sent.
    expect(rows[1]?.visitor_id).toBe(rows[0]?.visitor_id)
    expect(rows[0]?.visitor_id).toMatch(/^[0-9a-f]{32}$/)
    expect(rows[0]?.visitor_id).not.toBe(id)
    // A malformed id, or a source that counts by the day, falls back to the daily hash.
    expect(rows[2]?.visitor_id).not.toBe(rows[0]?.visitor_id)
    expect(rows[3]?.visitor_id).toBe(rows[2]?.visitor_id)
    // The id itself is never stored.
    for (const row of rows) expect(row.properties).not.toContain('$visitor_id')
  })

  it('takes the key from a bearer header or from the body (sendBeacon)', async () => {
    const { sink, post } = setup()
    expect(
      (await post({ events: [{ event: 'a' }] }, { authorization: `Bearer ${KEY}` })).status,
    ).toBe(202)
    const beacon = await post(JSON.stringify({ key: KEY, events: [{ event: 'b' }] }), {
      'content-type': 'text/plain',
    })
    expect(beacon.status).toBe(202)
    expect(sink.batches).toHaveLength(2)
  })

  it('refuses unknown keys', async () => {
    const res = await setup().post({ key: 'b'.repeat(32), events: [{ event: 'a' }] })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'invalid_key' })
  })

  it('explains invalid bodies', async () => {
    const { post } = setup()
    expect((await post('not json', { 'x-octadash-key': KEY })).status).toBe(400)
    const res = await post({ events: [{ event: '' }] }, { 'x-octadash-key': KEY })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      error: 'invalid_body',
      issues: [{ path: 'events.0.event' }],
    })
  })

  it('refuses oversized properties and bodies', async () => {
    const { post } = setup()
    const big = { events: [{ event: 'a', properties: { x: 'y'.repeat(40_000) } }] }
    const res = await post(big, { 'x-octadash-key': KEY })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'properties_too_large' })
    const huge = await post('x'.repeat(MAX_BODY_BYTES + 1), { 'x-octadash-key': KEY })
    expect(huge.status).toBe(413)
    // A body of several megabytes can take more than the default 5 s on a busy CI runner.
  }, 20_000)

  it('answers 429 with Retry-After when the worker is far behind', async () => {
    const { sink, post } = setup()
    sink.full = true
    const res = await post({ events: [{ event: 'a' }] }, { 'x-octadash-key': KEY })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(sink.batches).toHaveLength(0)
  })

  it('answers 503 when Valkey is unreachable, so the SDK retries', async () => {
    const { sink, post } = setup()
    sink.failing = true
    const res = await post({ events: [{ event: 'a' }] }, { 'x-octadash-key': KEY })
    expect(res.status).toBe(503)
  })
})

describe('event time', () => {
  it('uses the arrival time for events dated more than an hour ahead', async () => {
    const { sink, post } = setup()
    const ahead = new Date(Date.now() + 2 * 3_600_000).toISOString()
    await post({ events: [{ event: 'a', timestamp: ahead }] }, { 'x-octadash-key': KEY })
    const row = sink.batches[0]?.rows[0] as { timestamp: string; received_at: string }
    expect(row.timestamp).toBe(row.received_at)
  })
})

describe('privacy at the door', () => {
  it('keeps the person as a hash and drops properties that look personal', async () => {
    const { sink, post } = setup()
    await post(
      {
        events: [
          {
            event: 'signed_up',
            distinct_id: 'user-42',
            properties: {
              plan: 'pro',
              email: 'ana@shop.example',
              userPhone: '+55 11 99999-0000',
              note: 'write to ana@shop.example',
              tax_id: '123.456.789-09',
              company: { cnpj: '12.345.678/0001-90', size: 12 },
            },
          },
        ],
      },
      { 'x-octadash-key': KEY },
    )
    const row = sink.batches[0]?.rows[0] as { distinct_id: string; properties: string }
    expect(row.distinct_id).toMatch(/^[0-9a-f]{32}$/)
    expect(row.distinct_id).not.toBe('user-42')
    expect(JSON.parse(row.properties)).toEqual({ plan: 'pro', company: { size: 12 } })
  })

  it('keeps a customer id and name, unless they look like a person', async () => {
    const { sink, post } = setup()
    await post(
      {
        events: [
          {
            event: '$cost',
            properties: {
              $cost_provider: 'Google Maps',
              $cost_amount: 0.007,
              $customer: 'cus_123',
              $customer_name: 'Lumen Imóveis',
            },
          },
          {
            event: '$cost',
            properties: { $customer: 'ana@shop.example', $customer_name: '123.456.789-09' },
          },
        ],
      },
      { 'x-octadash-key': KEY },
    )
    const [first, second] = (sink.batches[0]?.rows ?? []) as { properties: string }[]
    expect(JSON.parse(first?.properties ?? '{}')).toMatchObject({
      $customer: 'cus_123',
      $customer_name: 'Lumen Imóveis',
    })
    expect(JSON.parse(second?.properties ?? '{}')).toEqual({})
  })
})

describe('PostHog SDKs', () => {
  const posthogEvent = (event: string, extra: Record<string, unknown> = {}) => ({
    event,
    timestamp: '2026-11-18T10:00:00.000Z',
    uuid: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
    properties: {
      token: KEY,
      distinct_id: 'anon-1',
      $device_id: 'anon-1',
      $session_id: 's-1',
      $current_url: 'https://shop.example/pricing',
      plan: 'pro',
      ...extra,
    },
  })

  it("reads PostHog's web vitals as traffic events", async () => {
    const { app, sink } = setup()
    const res = await app.request('/e/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
      body: JSON.stringify([
        posthogEvent('$web_vitals', { $web_vitals_LCP_value: 1800, $web_vitals_CLS_value: 0.02 }),
      ]),
    })
    expect(res.status).toBe(200)
    expect(sink.batches.map((batch) => batch.kind)).toEqual(['events'])
    const [row] = (sink.batches[0]?.rows ?? []) as {
      event: string
      path: string
      properties: string
    }[]
    expect(row).toMatchObject({ event: '$web_vitals', path: '/pricing' })
    expect(JSON.parse(row?.properties ?? '{}')).toMatchObject({ $web_vitals_LCP_value: 1800 })
  })

  it('takes posthog-js batches, gzipped, and keeps the rest apart in received', async () => {
    const { app, sink } = setup()
    const body = gzipSync(
      JSON.stringify([
        posthogEvent('$pageview'),
        posthogEvent('signed_up', { $set: { email: 'ana@shop.example' } }),
        posthogEvent('$autocapture'),
      ]),
    )
    // Recent posthog-js gzips without naming it anywhere.
    const res = await app.request('/e/', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: 'https://shop.example' },
      body,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 1 })
    expect(sink.batches.map((batch) => batch.kind)).toEqual(['received', 'events'])
    expect(sink.batches[0]?.rows[0]).toMatchObject({ kind: 'posthog.$autocapture' })
    const rows = sink.batches[1]?.rows as {
      event: string
      distinct_id: string
      session_id: string
      uuid: string
      properties: string
      path: string
    }[]
    expect(rows.map((r) => r.event)).toEqual(['$pageview', 'signed_up'])
    expect(rows[1]).toMatchObject({
      distinct_id: personId(scope.project_id, 'anon-1'),
      session_id: 's-1',
      uuid: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      path: '/pricing',
    })
    const properties = JSON.parse(rows[1]?.properties ?? '{}')
    expect(properties).toMatchObject({ plan: 'pro' })
    expect(properties).not.toHaveProperty('$set')
    expect(properties).not.toHaveProperty('$device_id')
    expect(properties).not.toHaveProperty('token')
  })

  it('takes server batches with api_key, and the form posthog-js used before', async () => {
    const { app, sink } = setup()
    const batch = await app.request('/batch/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: KEY,
        batch: [{ event: 'payment.confirmed', distinct_id: 'u-9', properties: { amount: 10 } }],
      }),
    })
    expect(batch.status).toBe(200)
    expect(sink.batches[0]?.rows[0]).toMatchObject({
      event: 'payment.confirmed',
      distinct_id: personId(scope.project_id, 'u-9'),
    })

    const form = new URLSearchParams({
      data: Buffer.from(JSON.stringify(posthogEvent('invite_sent'))).toString('base64'),
    })
    const res = await app.request('/i/v0/e/', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    expect(res.status).toBe(200)
    expect(sink.batches[1]?.rows[0]).toMatchObject({ event: 'invite_sent' })
  })

  it('takes the AI batches of posthog-node captureAi, like /batch/', async () => {
    const { app, sink } = setup()
    const res = await app.request('/i/v0/ai/batch/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: KEY,
        batch: [
          {
            event: '$ai_generation',
            distinct_id: 'u-9',
            properties: { $ai_model: 'gpt-4.1', $ai_input_tokens: 10, $ai_output_tokens: 5 },
          },
        ],
      }),
    })
    expect(res.status).toBe(200)
    expect(sink.batches[0]?.rows[0]).toMatchObject({ event: '$ai_generation' })
  })

  it('refuses a wrong key and lz-string bodies', async () => {
    const { app } = setup()
    const wrong = await app.request('/capture/', {
      method: 'POST',
      body: JSON.stringify({ api_key: 'nope', event: 'x', distinct_id: 'a' }),
    })
    expect(wrong.status).toBe(401)
    const lz = await app.request('/e/?compression=lz64', { method: 'POST', body: 'data=abc' })
    expect(lz.status).toBe(400)
  })

  it('answers flags with everything off and points the snippet to the library', async () => {
    const { app } = setup()
    const flags = await app.request('/flags/?v=2', { method: 'POST', body: '{}' })
    expect(await flags.json()).toMatchObject({
      featureFlags: {},
      autocapture_opt_out: true,
      sessionRecording: false,
    })
    const script = await app.request('/static/array.js')
    expect(script.status).toBe(302)
    expect(script.headers.get('location')).toContain('/static/array.js')
    expect((await app.request('/static/..%2Fx')).status).toBe(404)
  })
})

describe('OpenTelemetry logs', () => {
  const request = (records: Record<string, unknown>[]) => ({
    resourceLogs: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
        scopeLogs: [{ logRecords: records }],
      },
    ],
  })

  it('queues lines with the level, service and masking, under /v1 and /otlp/v1', async () => {
    const { app, sink } = setup()
    for (const path of ['/v1/logs', '/otlp/v1/logs']) {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-octadash-key': KEY },
        body: JSON.stringify(
          request([
            {
              timeUnixNano: '1794999990000000000',
              severityText: 'Information',
              body: { stringValue: 'Paid by ana@shop.example' },
              attributes: [{ key: 'password', value: { stringValue: 'hunter2' } }],
            },
          ]),
        ),
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({})
    }
    expect(sink.batches).toHaveLength(2)
    const row = (sink.batches[0]?.rows as Record<string, unknown>[] | undefined)?.[0]
    expect(row).toMatchObject({
      project_id: scope.project_id,
      source_id: scope.source_id,
      timestamp: '2026-11-18 11:06:30.000000000',
      level: 'info',
      severity_number: 9,
      service: 'api',
      body: 'Paid by [email]',
      attributes: { password: '[secret]' },
      masked: 2,
    })
    expect(sink.batches[0]?.kind).toBe('logs')
  })

  it('takes the key as a bearer token and gzip bodies, and refuses without a key', async () => {
    const { app, sink } = setup()
    const body = gzipSync(JSON.stringify(request([{ body: { stringValue: 'hi' } }])))
    const ok = await app.request('/v1/logs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        authorization: `Bearer ${KEY}`,
      },
      body,
    })
    expect(ok.status).toBe(200)
    expect(sink.batches).toHaveLength(1)
    const refused = await app.request('/v1/logs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request([])),
    })
    expect(refused.status).toBe(401)
  })

  it('refuses a body that is not OTLP', async () => {
    const res = await setup().app.request('/v1/logs', {
      method: 'POST',
      headers: { 'content-type': 'application/x-protobuf', 'x-octadash-key': KEY },
      body: new Uint8Array([0x0a, 0xff, 0x01]),
    })
    expect(res.status).toBe(400)
  })
})
