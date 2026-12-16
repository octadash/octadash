import { personId } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { activationRates, inactiveWeeks, keyEventAdoption, lifecycle } from './usage'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009c1'
const project = '00000000-0000-4000-8000-0000000009c2'
const DAY = 86_400_000
const now = new Date()
const ago = (days: number) => new Date(now.getTime() - days * DAY)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')
const signups = { names: ['signed_up'], custom: [] }

describe.skipIf(!chUrl)('activation and lifecycle (needs CLICKHOUSE_URL)', () => {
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
  const scope = (from: number, to: number) => ({
    orgId: org,
    projectIds: [project],
    from: ago(from),
    to: ago(to),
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
        // Ana signed up 6 days ago and activated a day later.
        event('ana', 'signed_up', 6),
        event('ana', 'project_created', 5),
        // Bia signed up 5 days ago and never activated.
        event('bia', 'signed_up', 5),
        event('bia', 'invited', 4),
        // Caio was active 40 days ago, then gone, then back 2 days ago.
        event('caio', 'opened', 40),
        event('caio', 'opened', 2),
        // Dani's last event was 20 days ago: inactive 6 days ago (14 days later).
        event('dani', 'opened', 25),
        event('dani', 'opened', 20),
      ],
    })
  })
  afterAll(async () => {
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    await client.close()
  })

  it('counts who activated within the window and how long it took', async () => {
    const [rate] = await activationRates(client, scope(7, 0), signups, [
      { projectId: project, event: 'project_created' },
    ])
    expect(rate).toEqual({ projectId: project, signedUp: 2, activated: 1, medianSeconds: 86_400 })
    expect(await activationRates(client, scope(7, 0), signups, [])).toEqual([])
  })

  it('shares out active people by key event', async () => {
    const adoption = await keyEventAdoption(client, scope(7, 0), [
      { projectId: project, event: 'invited' },
      { projectId: project, event: 'project_created' },
    ])
    expect(adoption.active.get(project)).toBe(3)
    expect(adoption.events).toEqual([
      { projectId: project, event: 'invited', people: 1 },
      { projectId: project, event: 'project_created', people: 1 },
    ])
  })

  it('finds who went inactive and who came back', async () => {
    const week = await lifecycle(
      client,
      { orgId: org, projectId: project, from: ago(7), to: now },
      14,
    )
    expect(week).toMatchObject({
      wentInactive: 1,
      reactivated: 1,
      inactivePeople: [who('dani')],
      reactivatedPeople: [who('caio')],
    })
  })

  it('counts people going inactive per week for the signal', async () => {
    const [row] = await inactiveWeeks(
      client,
      [{ orgId: org, projectId: project, inactiveDays: 14 }],
      now,
    )
    // Dani became inactive 6 days ago; Caio 26 days ago (40 - 14), in week 3.
    expect(row?.weeks).toEqual([1, 0, 0, 1, 0])
  })
})
