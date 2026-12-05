import { MemoryHeartbeats, MemorySalts, MemorySink } from '@octadash/queue'
import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { staticResolver } from './keys'

const TOKEN = `opb_${'p'.repeat(32)}`
const LOCATION = '00000000-0000-4000-8000-0000000000f1'
const MONITOR = '00000000-0000-4000-8000-0000000000c1'
const TARGETS = JSON.stringify({
  version: 'v1',
  monitors: [
    {
      id: MONITOR,
      kind: 'site',
      url: 'https://example.com',
      interval_seconds: 60,
      timeout_seconds: null,
      keyword: null,
      keyword_absent: false,
      payload: null,
    },
  ],
})

function setup(targets: string | null = TARGETS) {
  const pushed: [string, string][] = []
  const app = createApp({
    sink: new MemorySink(),
    keys: staticResolver({}),
    heartbeats: { resolver: { resolve: async () => null }, store: new MemoryHeartbeats() },
    salts: new MemorySalts(),
    probes: {
      resolver: { resolve: async (token) => (token === TOKEN ? LOCATION : null) },
      targets: async () => targets,
      push: async (location, results) => {
        pushed.push([location, results])
      },
    },
    now: () => 1_795_000_000_000,
  })
  return { app, pushed }
}

const auth = { authorization: `Bearer ${TOKEN}` }

describe('probe routes', () => {
  it('gives a probe the monitors, and nothing new when the version did not change', async () => {
    const { app } = setup()
    const res = await app.request('/o/v1/probe/monitors', { headers: auth })
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).toBe('"v1"')
    const body = (await res.json()) as { monitors: { id: string }[] }
    expect(body.monitors[0]?.id).toBe(MONITOR)
    const again = await app.request('/o/v1/probe/monitors', {
      headers: { ...auth, 'if-none-match': '"v1"' },
    })
    expect(again.status).toBe(304)
  })

  it('answers an empty list before the worker wrote one', async () => {
    const res = await setup(null).app.request('/o/v1/probe/monitors', { headers: auth })
    expect(await res.json()).toEqual({ version: '', monitors: [] })
  })

  it('refuses an unknown token', async () => {
    const { app, pushed } = setup()
    expect((await app.request('/o/v1/probe/monitors')).status).toBe(401)
    const res = await app.request('/o/v1/probe/results', {
      method: 'POST',
      headers: { authorization: `Bearer opb_${'x'.repeat(32)}` },
      body: JSON.stringify({ results: [] }),
    })
    expect(res.status).toBe(401)
    expect(pushed).toEqual([])
  })

  it("queues a probe's results with its place", async () => {
    const { app, pushed } = setup()
    const result = {
      monitor_id: MONITOR,
      at: 1_795_000_000_000,
      up: false,
      status: 503,
      duration_ms: 120,
      error: 'HTTP 503',
      ip: '203.0.113.7',
    }
    const res = await app.request('/o/v1/probe/results', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ results: [result] }),
    })
    expect(await res.json()).toEqual({ ok: true, accepted: 1 })
    expect(pushed).toEqual([[LOCATION, JSON.stringify([result])]])
  })

  it('refuses results that are not results', async () => {
    const { app, pushed } = setup()
    const res = await app.request('/o/v1/probe/results', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ results: [{ monitor_id: 'nope' }] }),
    })
    expect(res.status).toBe(400)
    expect(pushed).toEqual([])
  })
})
