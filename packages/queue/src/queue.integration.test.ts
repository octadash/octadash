import { createLogger } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeEntries, startConsumer } from './consumer'
import { ValkeyHeartbeats } from './heartbeats'
import { ValkeyIngestUsage } from './ingest-usage'
import { type LiveEvent, ValkeyLiveHub, ValkeyLivePublisher } from './live'
import { ValkeyProbes } from './probes'
import { ValkeySink } from './sink'
import { ValkeySurveyAudience } from './survey-audience'
import { createValkey, type Redis, STREAMS, WRITERS_GROUP } from './streams'

const url = process.env.VALKEY_URL
const log = createLogger('test', 'silent')

describe('decodeEntries', () => {
  it('flattens batches and sets unreadable entries aside', () => {
    expect(
      decodeEntries([
        ['1-0', ['b', '[{"a":1},{"a":2}]']],
        ['2-0', ['b', 'not json']],
        ['3-0', ['x', '[]']],
      ]),
    ).toEqual({ rows: [{ a: 1 }, { a: 2 }], ids: ['1-0', '2-0', '3-0'], bad: ['2-0', '3-0'] })
  })
})

describe.skipIf(!url)('valkey streams (needs VALKEY_URL)', () => {
  let redis: Redis

  beforeAll(() => {
    redis = createValkey(url ?? '', { name: 'octadash-test' })
  })

  afterAll(async () => {
    await redis.del(STREAMS.events)
    redis.disconnect()
  })

  it('delivers every batch, retries a failed write and deletes what was written', async () => {
    await redis.del(STREAMS.events)
    const sink = new ValkeySink(redis, { pollMs: 50, maxPending: 3 })
    await sink.write('events', [{ n: 1 }])
    await sink.write('events', [{ n: 2 }, { n: 3 }])

    const written: unknown[] = []
    const tokens: string[] = []
    let failures = 1
    const consumer = startConsumer(
      redis,
      'events',
      async (rows, token) => {
        tokens.push(token)
        if (failures-- > 0) throw new Error('clickhouse down')
        written.push(...rows)
      },
      { log, blockMs: 100, consumer: 'test' },
    )
    const deadline = Date.now() + 10_000
    while (written.length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    await consumer.stop()

    expect(written).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
    // The retry used the same token, so ClickHouse can drop a duplicate insert.
    expect(tokens[0]).toBe(tokens[1])
    expect(await redis.xlen(STREAMS.events)).toBe(0)
    const pending = (await redis.xpending(STREAMS.events, WRITERS_GROUP)) as [number]
    expect(pending[0]).toBe(0)
    sink.stop()
  })

  it('keeps reading one stream while another waits empty on the same connection', async () => {
    await redis.del(STREAMS.events, STREAMS.spans)
    const sink = new ValkeySink(redis, { pollMs: 50, maxPending: 100 })
    const written: unknown[] = []
    // A long wait on the empty stream: on a shared connection it would hold the other.
    const idle = startConsumer(redis, 'spans', async () => {}, {
      log,
      blockMs: 3_000,
      consumer: 'idle',
    })
    const busy = startConsumer(
      redis,
      'events',
      async (rows) => {
        written.push(...rows)
      },
      { log, blockMs: 3_000, count: 1, consumer: 'busy' },
    )
    await new Promise((r) => setTimeout(r, 200))
    const started = Date.now()
    for (let n = 0; n < 5; n++) await sink.write('events', [{ n }])
    while (written.length < 5 && Date.now() - started < 10_000) {
      await new Promise((r) => setTimeout(r, 20))
    }
    // Five rounds of one entry each, none waiting behind the idle stream's 3 s.
    expect(written).toHaveLength(5)
    expect(Date.now() - started).toBeLessThan(2_000)
    await Promise.all([idle.stop(), busy.stop()])
    sink.stop()
  }, 20_000)

  it('reports a full queue', async () => {
    await redis.del(STREAMS.events)
    const sink = new ValkeySink(redis, { pollMs: 20, maxPending: 2 })
    expect(sink.isFull('events')).toBe(false)
    await sink.write('events', [{}])
    await sink.write('events', [{}])
    await new Promise((r) => setTimeout(r, 100))
    expect(sink.isFull('events')).toBe(true)
    sink.stop()
  })
  it('records and reads heartbeat pings', async () => {
    const store = new ValkeyHeartbeats(redis)
    const id = crypto.randomUUID()
    await store.record(id, 1_795_000_000_000)
    const pings = await store.read([id, crypto.randomUUID()])
    expect([...pings]).toEqual([[id, 1_795_000_000_000]])
    expect((await store.read([])).size).toBe(0)
    await redis.del(`octadash:hb:${id}`)
  })

  it('keeps the output a job sent with its ping or failure', async () => {
    const store = new ValkeyHeartbeats(redis)
    const id = crypto.randomUUID()
    await store.record(id, 1_000, 'backup ok')
    await store.recordFailure(id, 2_000, 'disk full')
    await store.record(id, 3_000)
    expect([...(await store.readOutputs([id], false))]).toEqual([
      [id, { at: 1_000, output: 'backup ok' }],
    ])
    expect([...(await store.readOutputs([id], true))]).toEqual([
      [id, { at: 2_000, output: 'disk full' }],
    ])
    await redis.del(
      `octadash:hb:${id}`,
      `octadash:hbf:${id}`,
      `octadash:hbo:${id}`,
      `octadash:hbfo:${id}`,
    )
  })

  it('forwards live events to the listeners of each organization', async () => {
    const subscriber = createValkey(url ?? '', { name: 'octadash-test-live' })
    const hub = new ValkeyLiveHub(subscriber)
    const publisher = new ValkeyLivePublisher(redis, () => 42)
    const org = crypto.randomUUID()
    const seen: LiveEvent[] = []
    const stop = await hub.subscribe([org, null], (event) => seen.push(event))
    await publisher.publish(org, 'incidents')
    await publisher.publish(crypto.randomUUID(), 'incidents')
    await publisher.publish(null, 'watcher')
    await new Promise((r) => setTimeout(r, 100))
    expect(seen).toEqual([
      { topic: 'incidents', at: 42 },
      { topic: 'watcher', at: 42 },
    ])
    stop()
    await publisher.publish(org, 'monitors')
    await new Promise((r) => setTimeout(r, 100))
    expect(seen).toHaveLength(2)
    subscriber.disconnect()
  })
})

describe.skipIf(!url)('probe results (needs VALKEY_URL)', () => {
  it('keeps the people of a survey shown to a segment, replaced whole', async () => {
    const redis = createValkey(url ?? '', { name: 'octadash-test' })
    const audience = new ValkeySurveyAudience(redis)
    const [a, b] = ['survey-test-a', 'survey-test-b']
    await audience.write(a, ['p1', 'p2'])
    await audience.write(b, ['p2'])
    expect(await audience.holding([a, b], 'p2')).toEqual(new Set([a, b]))
    expect(await audience.holding([a, b], 'p1')).toEqual(new Set([a]))
    await audience.write(a, ['p3'])
    expect(await audience.holding([a], 'p1')).toEqual(new Set())
    expect(await redis.ttl(`octadash:survey:${a}:people`)).toBeGreaterThan(0)
    await audience.write(b, [])
    expect(await audience.holding([b], 'p2')).toEqual(new Set())
    await audience.remove([a])
    expect(await audience.holding([a], 'p3')).toEqual(new Set())
    redis.disconnect()
  })

  it('keeps the targets and gives results back after a cursor', async () => {
    const redis = createValkey(url ?? '', { name: 'octadash-test' })
    await redis.del('octadash:probe:results', 'octadash:probe:cursor', 'octadash:probe:targets')
    const probes = new ValkeyProbes(redis)
    await probes.writeTargets('{"version":"a","monitors":[]}')
    expect(await probes.readTargets()).toBe('{"version":"a","monitors":[]}')
    await probes.push('loc-1', '[1]')
    await probes.push('loc-2', '[2]')
    const all = await probes.read('0')
    expect(all.map((b) => [b.location, b.results])).toEqual([
      ['loc-1', '[1]'],
      ['loc-2', '[2]'],
    ])
    await probes.saveCursor(all[0]?.id ?? '')
    const after = await probes.read((await probes.readCursor()) ?? '0')
    expect(after.map((b) => b.location)).toEqual(['loc-2'])
    await redis.del('octadash:probe:results', 'octadash:probe:cursor', 'octadash:probe:targets')
    redis.disconnect()
  })
})

describe.skipIf(!url)('ingest usage (needs VALKEY_URL)', () => {
  it('counts items and refusals per organization, month and source', async () => {
    const redis = createValkey(url ?? '', { name: 'octadash-test' })
    const usage = new ValkeyIngestUsage(redis)
    const org = crypto.randomUUID()
    const at = new Date('2026-12-05T12:00:00Z')
    usage.add(org, 'src-a', 'items', 10, at)
    usage.add(org, 'src-a', 'items', 5, at)
    usage.add(org, null, 'items', 2, at)
    usage.add(org, 'src-a', 'rate_limited', 3, at)
    usage.add(org, 'src-a', 'items', 7, new Date('2026-11-30T23:59:59Z'))
    expect(await usage.itemsThisMonth(org, at)).toBe(17)
    await usage.flush()
    usage.add(org, 'src-b', 'over_quota', 1, at)
    expect(await usage.itemsThisMonth(org, at)).toBe(17)
    await usage.flush()
    expect(await usage.read(org, '2026-12')).toEqual({
      month: '2026-12',
      items: 17,
      refused: { rate_limited: 3, over_quota: 1 },
      leftOut: { dropped: 0, sampled: 0 },
      invalid: 0,
      bySource: {
        'src-a': { items: 15, rate_limited: 3, over_quota: 0, dropped: 0, sampled: 0, invalid: 0 },
        'src-b': { items: 0, rate_limited: 0, over_quota: 1, dropped: 0, sampled: 0, invalid: 0 },
      },
    })
    expect((await usage.read(org, '2026-11')).items).toBe(7)
    await redis.del(`octadash:ingest-usage:${org}:2026-12`, `octadash:ingest-usage:${org}:2026-11`)
    redis.disconnect()
  })
})
