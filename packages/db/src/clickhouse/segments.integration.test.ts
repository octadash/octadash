import { personId } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { eventAlertValues } from './event-alerts'
import { migrateClickHouse } from './migrate'
import { insertPersonUpdates } from './people'
import { segmentMembers, segmentSize } from './segments'
import { funnelSteps, usageTotals } from './usage'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005e1'
const project = '00000000-0000-4000-8000-0000000005e2'
const DAY = 86_400_000
const now = new Date()
const ago = (days: number) => new Date(now.getTime() - days * DAY)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
const signups = { names: ['signed_up'], custom: [] }

describe.skipIf(!chUrl)('segments (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const who = (id: string) => personId(project, id)
  const event = (id: string, name: string, daysAgo: number) => ({
    org_id: org,
    project_id: project,
    timestamp: time(ago(daysAgo)),
    event: name,
    distinct_id: who(id),
    retention_days: 395,
  })
  const scope = { orgId: org, projectIds: [project], from: ago(10), to: now }
  const clean = () =>
    Promise.all(
      ['events', 'person_updates'].map((table) =>
        client.command({
          query: `ALTER TABLE ${table} DELETE WHERE org_id = '${org}'`,
          clickhouse_settings: { mutations_sync: '1' },
        }),
      ),
    )

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await clean()
    await client.insert({
      table: 'events',
      format: 'JSONEachRow',
      values: [
        // Ana exported 3 times this week, Bia once, Caio never.
        event('ana', 'report_exported', 1),
        event('ana', 'report_exported', 2),
        event('ana', 'report_exported', 3),
        event('bia', 'report_exported', 2),
        event('caio', 'opened', 1),
        event('ana', 'opened', 1),
        event('bia', 'opened', 1),
      ],
    })
    const update = (id: string, set: Record<string, string>, set_once = {}) => ({
      org_id: org,
      project_id: project,
      person: who(id),
      app_id: id,
      at: time(ago(1)),
      first_at: time(ago(5)),
      set,
      set_once,
    })
    await insertPersonUpdates(client, [
      update('ana', { plan: '"pro"' }),
      update('bia', { plan: '"free"' }, { company: '"Acme Pro Tools"' }),
      { ...update('bia', { plan: '"pro"' }), at: time(ago(3)) },
    ])
  })
  afterAll(async () => {
    await clean()
    await client.close()
  })

  const did = (times: number) => ({
    kind: 'did' as const,
    event: 'report_exported',
    days: 7,
    times,
    projectId: project,
  })

  it('counts the people who did an event some times, or did not', async () => {
    expect(await segmentSize(client, org, did(1))).toBe(2)
    expect(await segmentSize(client, org, did(3))).toBe(1)
    expect(
      await segmentSize(client, org, {
        kind: 'did_not',
        event: 'report_exported',
        days: 7,
        projectId: project,
      }),
    ).toBe(1)
  })

  it('lists the hashes of the people, for surveys shown to a segment', async () => {
    expect((await segmentMembers(client, org, did(1))).sort()).toEqual(
      [who('ana'), who('bia')].sort(),
    )
    expect(await segmentMembers(client, org, did(1), new Date(), 1)).toHaveLength(1)
  })

  it('reads the newest value of a profile property', async () => {
    const property = (op: 'is' | 'contains' | 'set', name: string, value: string) => ({
      kind: 'property' as const,
      property: name,
      op,
      value,
      projectId: project,
    })
    // Bia was pro 3 days ago and is free now.
    expect(await segmentSize(client, org, property('is', 'plan', 'PRO'))).toBe(1)
    expect(await segmentSize(client, org, property('contains', 'company', 'pro'))).toBe(1)
    expect(await segmentSize(client, org, property('set', 'plan', ''))).toBe(2)
  })

  it('filters Product usage, funnels and event alerts to the segment', async () => {
    const everyone = await usageTotals(client, scope, signups, [])
    const heavy = await usageTotals(client, { ...scope, segment: did(3) }, signups, [])
    expect(everyone.active).toBe(3)
    expect(heavy.active).toBe(1)
    expect(
      await funnelSteps(client, { ...scope, segment: did(1) }, ['report_exported', 'opened'], 7),
    ).toEqual([2, 2])
    const alert = {
      orgId: org,
      event: 'opened',
      filters: [],
      measure: 'count' as const,
      measureProperty: null,
    }
    const [all] = await eventAlertValues(client, alert, [project], ago(10), now)
    const [some] = await eventAlertValues(
      client,
      { ...alert, segment: did(3) },
      [project],
      ago(10),
      now,
    )
    expect(all?.count).toBe(3)
    expect(some?.count).toBe(1)
  })
})
