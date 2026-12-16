import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { dataQuality, eventRhythms, sampleModulo } from './quality'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009e1'
const project = '00000000-0000-4000-8000-0000000009e2'
const empty = '00000000-0000-4000-8000-0000000009e3'
const HOUR = 3_600_000
const now = new Date()
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

describe('sample size', () => {
  it('reads every row up to the budget, then one in N', () => {
    expect(sampleModulo(10)).toBe(1)
    expect(sampleModulo(2_000_000)).toBe(1)
    expect(sampleModulo(2_000_001)).toBe(2)
    expect(sampleModulo(100, 10)).toBe(10)
  })
})

describe.skipIf(!chUrl)('data quality (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  let n = 0
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
  const event = (
    name: string,
    hoursAgo: number,
    properties: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) => ({
    org_id: org,
    project_id: project,
    uuid: id(),
    timestamp: time(ago(hoursAgo)),
    received_at: time(ago(hoursAgo)),
    event: name,
    distinct_id: '',
    properties: JSON.stringify(properties),
    host: 'shop.example',
    retention_days: 395,
    ...extra,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    for (const table of ['events', 'errors', 'received']) {
      await client.command({
        query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'`,
        clickhouse_settings: { mutations_sync: '1' },
      })
    }
    const copy = event('checkout', 2, { plan: 'pro', coupon: 'x' })
    await client.insert({
      table: 'events',
      format: 'JSONEachRow',
      values: [
        // 60 checkouts with plan and coupon yesterday, 60 today with plan only.
        ...Array.from({ length: 60 }, () => event('checkout', 30, { plan: 'pro', coupon: 'x' })),
        ...Array.from({ length: 59 }, () => event('checkout', 2, { plan: 'pro' })),
        copy,
        { ...copy, received_at: time(ago(1.9)) },
        event('$pageview', 1, {}, { host: 'localhost' }),
        event('signup', 1, { $environment: 'Development' }),
        // Happened 5 hours ago, arrived 1 hour ago: an app that was offline.
        { ...event('opened', 5), received_at: time(ago(1)) },
        // Dated 1 hour ahead of its arrival: a clock ahead.
        { ...event('opened', 1), timestamp: time(ago(0)), received_at: time(ago(1)) },
      ],
    })
    await client.insert({
      table: 'received',
      format: 'JSONEachRow',
      values: [
        {
          org_id: org,
          project_id: project,
          source_id: '00000000-0000-4000-8000-0000000009e4',
          kind: 'dropped:logs',
          timestamp: time(ago(3)),
          received_at: time(ago(3)),
          payload: JSON.stringify({ reason: 'drop_rule', count: 42 }),
          encoding: 'json',
          bytes: 0,
          masked: 0,
          retention_days: 30,
        },
      ],
    })
  })
  afterAll(async () => {
    for (const table of ['events', 'errors', 'received']) {
      await client.command({ query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'` })
    }
    await client.close()
  })

  it('tells coverage, delays, duplicates, test data, missing properties and what was left out', async () => {
    const [first, second] = await dataQuality(client, org, [project, empty], now)
    const q = first as NonNullable<typeof first>
    const none = second as NonNullable<typeof second>
    expect(q.coverage.event.items).toBe(124)
    expect(q.coverage.pageview.items).toBe(1)
    expect(q.coverage.error).toEqual({ items: 0, last: null })
    expect(q.delay.late).toBe(1)
    expect(q.delay.future).toBe(1)
    expect(q.duplicates).toBe(1)
    expect(q.sampled).toBe(1)
    expect(q.testData).toEqual(
      expect.arrayContaining([
        { where: 'host', value: 'localhost', items: 1 },
        { where: 'environment', value: 'development', items: 1 },
      ]),
    )
    expect(q.missing).toEqual([
      { event: 'checkout', property: 'coupon', before: 1, now: expect.closeTo(2 / 61, 3) },
    ])
    expect(q.leftOut).toEqual([{ kind: 'logs', reason: 'drop_rule', items: 42 }])
    expect(none.coverage.event.items).toBe(0)
    expect(none.delay.events).toBe(0)
  })

  it('reads the rhythm of each product over the day before the last hour', async () => {
    const rhythm = (await eventRhythms(client, now)).find((r) => r.projectId === project)
    expect(rhythm).toMatchObject({ orgId: org, events: 65, hours: 2 })
  })
})
