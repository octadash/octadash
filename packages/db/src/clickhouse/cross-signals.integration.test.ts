import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { signupsAround, signupTraffic } from './usage'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000039c1'
const quiet = '00000000-0000-4000-8000-0000000039c2'
const busy = '00000000-0000-4000-8000-0000000039c3'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const at = new Date(Math.floor(Date.now() / HOUR) * HOUR)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
const signups = { names: ['signed_up'], custom: [] }
// A new block every run: the table drops a block it has seen before.
const run = crypto.randomUUID()

describe.skipIf(!chUrl)('cross signals (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const event = (project: string, name: string, msAgo: number, n = 1) =>
    Array.from({ length: n }, (_, i) => ({
      org_id: org,
      project_id: project,
      timestamp: time(new Date(at.getTime() - msAgo - i * 1000)),
      event: name,
      distinct_id: `${run}-${project}-${name}-${msAgo}-${i}`,
      retention_days: 395,
    }))

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    const values = []
    for (let day = 1; day <= 7; day++) {
      // The same 2 hours on each of the days before: 4 sign-ups, 50 views.
      values.push(...event(quiet, 'signed_up', day * DAY + HOUR, 4))
      values.push(...event(quiet, '$pageview', day * DAY + HOUR, 50))
      values.push(...event(busy, 'signed_up', day * DAY + HOUR, 2))
      values.push(...event(busy, '$pageview', day * DAY + HOUR, 20))
    }
    // Now: the quiet product keeps its views with no sign-up; the busy one signs people up.
    values.push(...event(quiet, '$pageview', HOUR, 48))
    values.push(...event(busy, 'signed_up', HOUR, 3))
    values.push(...event(busy, '$pageview', HOUR, 20))
    // Outside the span: not counted.
    values.push(...event(quiet, 'signed_up', 5 * HOUR, 9))
    await client.insert({ table: 'events', format: 'JSONEachRow', values })
  })
  afterAll(async () => {
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    await client.close()
  })

  it('reads sign-ups of a window and of the same window on the days before', async () => {
    const around = await signupsAround(
      client,
      { orgId: org, projectId: quiet },
      { from: new Date(at.getTime() - 2 * HOUR), to: at },
      signups,
    )
    expect(around).toEqual({ now: 0, before: [4, 4, 4, 4, 4, 4, 4] })
  })

  it('reads sign-ups and page views of a span against the same hours before', async () => {
    const rows = (await signupTraffic(client, at, 2, signups)).filter((r) => r.orgId === org)
    const of = (id: string) => rows.find((r) => r.projectId === id)
    expect(of(quiet)).toEqual({
      orgId: org,
      projectId: quiet,
      signups: 0,
      views: 48,
      signupsBefore: 28,
      viewsBefore: 350,
    })
    expect(of(busy)).toMatchObject({ signups: 3, views: 20, signupsBefore: 14, viewsBefore: 140 })
  })
})
