import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { loginEventCandidates, loginFailureHours, loginFailureTotals } from './logins'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009d1'
const project = '00000000-0000-4000-8000-0000000009d2'
const quiet = '00000000-0000-4000-8000-0000000009d3'
const HOUR = 3_600_000
const now = new Date()
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

describe.skipIf(!chUrl)('failed logins (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const event = (projectId: string, name: string, hoursAgo: number) => ({
    org_id: org,
    project_id: projectId,
    timestamp: time(ago(hoursAgo)),
    event: name,
    distinct_id: '',
    retention_days: 395,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    await client.insert({
      table: 'events',
      format: 'JSONEachRow',
      values: [
        // 30 in the last hour, 14 spread over the week before, one 2 days back.
        ...Array.from({ length: 30 }, () => event(project, 'login_failed', 0.5)),
        ...Array.from({ length: 14 }, (_, i) => event(project, 'login_failed', 2 + i * 10)),
        event(project, 'login_failed', 48),
        event(project, 'signed_in', 0.5),
        event(quiet, 'auth_error', 3),
        event(quiet, 'page_view', 3),
      ],
    })
  })
  afterAll(async () => {
    await client.command({ query: `ALTER TABLE events DELETE WHERE org_id = '${org}'` })
    await client.close()
  })

  it('counts the last hour and the week before, per product and its own event', async () => {
    const rows = await loginFailureHours(
      client,
      [
        { orgId: org, projectId: project, event: 'login_failed' },
        { orgId: org, projectId: quiet, event: 'login_failed' },
      ],
      now,
    )
    expect(rows.map((r) => [r.projectId, r.lastHour, r.week])).toEqual([
      [project, 30, 15],
      [quiet, 0, 0],
    ])
  })

  it('totals 24 hours and 7 days', async () => {
    const totals = await loginFailureTotals(
      client,
      org,
      [{ projectId: project, event: 'login_failed' }],
      now,
    )
    expect(totals.get(project)).toEqual({ day: 33, week: 45 })
  })

  it('offers only names that look like a failed login', async () => {
    const found = await loginEventCandidates(client, org, [project, quiet], now)
    expect(found.get(project)).toEqual(['login_failed'])
    expect(found.get(quiet)).toEqual(['auth_error'])
  })
})
