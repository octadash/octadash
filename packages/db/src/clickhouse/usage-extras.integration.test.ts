import { personId } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { northStarWeeks, stickiness, userPaths } from './usage'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007a1'
const project = '00000000-0000-4000-8000-0000000007a2'
const DAY = 86_400_000
const now = new Date()
const ago = (days: number, minutes = 0) => new Date(now.getTime() - days * DAY - minutes * 60_000)
const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

describe.skipIf(!chUrl)('stickiness, paths and North Star (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const event = (id: string, name: string, at: Date, properties = '{}') => ({
    org_id: org,
    project_id: project,
    timestamp: time(at),
    event: name,
    distinct_id: personId(project, id),
    properties,
    retention_days: 395,
  })
  const scope = { orgId: org, projectIds: [project], from: ago(28), to: now }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    const values = []
    // Ana comes every day of the 28; Bia once.
    for (let d = 0; d < 28; d++) values.push(event('ana', 'opened', ago(d, 30)))
    values.push(event('bia', 'opened', ago(3, 30)))
    // Paths from signed_up: Ana and Bia go to the welcome page then create; Caio invites.
    values.push(event('ana', 'signed_up', ago(10, 50)))
    values.push(event('ana', '$pageview', ago(10, 40), '{"$pathname":"/welcome"}'))
    values.push(event('ana', '$pageview', ago(10, 39), '{"$pathname":"/welcome"}'))
    values.push(event('ana', 'project_created', ago(10, 35)))
    values.push(event('bia', 'signed_up', ago(4, 50)))
    values.push(event('bia', '$pageview', ago(4, 40), '{"$pathname":"/welcome"}'))
    values.push(event('bia', 'project_created', ago(4, 35)))
    values.push(event('caio', 'signed_up', ago(2, 50)))
    values.push(event('caio', 'invited', ago(2, 40)))
    // North Star: report_exported, 2 people this week, 1 person twice 2 weeks ago.
    values.push(event('ana', 'report_exported', ago(1)))
    values.push(event('bia', 'report_exported', ago(2)))
    values.push(event('ana', 'report_exported', ago(15)))
    values.push(event('ana', 'report_exported', ago(16)))
    await client.insert({ table: 'events', format: 'JSONEachRow', values })
  })
  afterAll(async () => {
    await client.command({
      query: `ALTER TABLE events DELETE WHERE org_id = '${org}'`,
      clickhouse_settings: { mutations_sync: '1' },
    })
    await client.close()
  })

  it('averages people per day and per week against the period', async () => {
    const s = await stickiness(client, scope)
    expect(s.monthly).toBe(3)
    expect(s.daily).toBeGreaterThan(1)
    expect(s.daily).toBeLessThan(1.5)
    // Week by week: Ana, Bia and Caio this week, then Ana alone in each of the 3 before.
    expect(s.weekly).toBe(1.5)
  })

  it('finds the paths after and before an event', async () => {
    const after = await userPaths(client, scope, 'signed_up')
    expect(after.started).toBe(3)
    expect(after.paths[0]).toEqual({
      steps: ['$pageview /welcome', 'project_created', 'opened'],
      people: 2,
    })
    const before = await userPaths(client, scope, 'project_created', { before: true, depth: 2 })
    expect(before.paths[0]?.steps).toEqual(['$pageview /welcome', 'signed_up'])
  })

  it('counts the North Star week by week', async () => {
    expect(await northStarWeeks(client, scope, 'report_exported', 'people', 3)).toEqual([1, 0, 2])
    expect(await northStarWeeks(client, scope, 'report_exported', 'count', 3)).toEqual([2, 0, 2])
  })
})
