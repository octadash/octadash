import { MemoryHeartbeats, MemorySalts, MemorySink } from '@octadash/queue'
import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { type IngestScope, staticResolver } from './keys'
import { BURST_SECONDS, createGate, type UsageCounter } from './limits'

const scope: IngestScope = {
  org_id: '00000000-0000-4000-8000-00000000000a',
  project_id: '00000000-0000-4000-8000-0000000000b1',
  source_id: '00000000-0000-4000-8000-0000000000c1',
  visitor_mode: 'daily',
}

function counter(start = 0) {
  const counts: Record<string, number> = {}
  let stored = start
  const usage: UsageCounter = {
    add(_org, source, field, n) {
      counts[`${field}:${source}`] = (counts[`${field}:${source}`] ?? 0) + n
      if (field === 'items') stored += n
    },
    itemsThisMonth: async () => stored,
  }
  return { usage, counts }
}

describe('createGate', () => {
  it('lets a burst of ten seconds through, then refuses until the bucket refills', async () => {
    let t = 0
    const { usage, counts } = counter()
    const gate = createGate({ defaultRate: 10, usage, now: () => t })
    expect(await gate.admit(scope, 10 * BURST_SECONDS)).toBeNull()
    expect(await gate.admit(scope, 5)).toEqual({ error: 'rate_limited', retryAfter: 1 })
    t += 500
    expect(await gate.admit(scope, 5)).toBeNull()
    expect(counts[`items:${scope.source_id}`]).toBe(105)
    expect(counts[`rate_limited:${scope.source_id}`]).toBe(5)
  })

  it("uses the source's own rate, and 0 means no limit", async () => {
    const gate = createGate({ defaultRate: 1, now: () => 0 })
    expect(await gate.admit({ ...scope, rate_limit: 0 }, 1_000_000)).toBeNull()
    expect(await gate.admit({ ...scope, rate_limit: 100 }, 1000)).toBeNull()
    expect(await gate.admit({ ...scope, rate_limit: 100 }, 1)).toMatchObject({
      error: 'rate_limited',
    })
  })

  it('takes a batch bigger than the bucket once it is full, then makes the source wait', async () => {
    let t = 0
    const gate = createGate({ defaultRate: 1, now: () => t })
    expect(await gate.admit(scope, 50)).toBeNull()
    expect(await gate.admit(scope, 1)).toEqual({ error: 'rate_limited', retryAfter: 41 })
    t += 41_000
    expect(await gate.admit(scope, 1)).toBeNull()
  })

  it('keeps sources apart', async () => {
    const gate = createGate({ defaultRate: 1, now: () => 0 })
    expect(await gate.admit(scope, 10)).toBeNull()
    expect(await gate.admit({ ...scope, source_id: 'other' }, 10)).toBeNull()
  })

  it("refuses past the organization's quota until the month turns", async () => {
    const t = Date.UTC(2026, 11, 31, 23, 0, 0)
    const { usage, counts } = counter(95)
    const gate = createGate({ defaultRate: 0, usage, now: () => t })
    const limited = { ...scope, monthly_quota: 100 }
    expect(await gate.admit(limited, 5)).toBeNull()
    expect(await gate.admit(limited, 1)).toEqual({ error: 'over_quota', retryAfter: 3600 })
    expect(counts[`over_quota:${scope.source_id}`]).toBe(1)
    expect(await gate.admit(scope, 1)).toBeNull()
  })
})

describe('ingest limits', () => {
  it('answers 429 with Retry-After and queues nothing past the rate', async () => {
    const sink = new MemorySink()
    const KEY = 'a'.repeat(32)
    const app = createApp({
      sink,
      keys: staticResolver({ [KEY]: { ...scope, rate_limit: 1 } }),
      heartbeats: {
        resolver: { resolve: async () => null },
        store: new MemoryHeartbeats(),
      },
      salts: new MemorySalts(),
      gate: createGate({ defaultRate: 1000, now: () => 0 }),
      now: () => 1_795_000_000_000,
    })
    const post = (n: number) =>
      app.request('/o/v1/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          key: KEY,
          events: Array.from({ length: n }, () => ({ event: 'signed_up' })),
        }),
      })
    expect((await post(10)).status).toBe(202)
    const refused = await post(1)
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('1')
    expect(await refused.json()).toMatchObject({ error: 'rate_limited' })
    expect(sink.batches.filter((b) => b.kind === 'events').flatMap((b) => b.rows)).toHaveLength(10)
  })
})
