import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { eventChart } from './event-breakdown'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004c2'

describe.skipIf(!url)('event chart (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('counts, counts people and sums a property per hour, split by another', async () => {
    const project = crypto.randomUUID()
    const from = new Date('2026-12-10T10:00:00Z')
    const to = new Date('2026-12-10T12:00:00Z')
    const event = (
      minutes: number,
      person: string,
      properties: Record<string, unknown>,
    ): EventRow => {
      const at = toClickHouseTime(new Date(from.getTime() + minutes * 60_000))
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event: 'purchase',
        distinct_id: person,
        session_id: '',
        properties: JSON.stringify(properties),
      }
    }
    await insertEvents(client, [
      event(5, 'a', { amount: 10, plan: 'pro' }),
      event(10, 'a', { amount: '5.5', plan: 'pro' }),
      event(20, 'b', { amount: 4, plan: 'free' }),
      event(70, 'c', { amount: 100, plan: 'pro' }),
      event(80, 'c', { plan: 'free' }),
    ])
    const scope = { orgId: org, projectIds: [project], from, to, timeZone: 'UTC' }
    const query = { event: 'purchase', filters: [], by: null, property: null }

    const count = await eventChart(client, scope, { ...query, measure: 'count' }, 'hour')
    expect(count.total).toBe(5)
    expect(count.lines[0]?.points.map((p) => p.value)).toEqual([3, 2])

    const people = await eventChart(client, scope, { ...query, measure: 'people' }, 'hour')
    expect(people.total).toBe(3)
    expect(people.lines[0]?.points.map((p) => p.value)).toEqual([2, 1])

    const sum = await eventChart(
      client,
      scope,
      { ...query, measure: 'sum', property: 'amount', by: 'plan' },
      'hour',
    )
    expect(sum.total).toBe(119.5)
    expect(sum.lines.map((l) => [l.value, l.points.map((p) => p.value)])).toEqual([
      ['pro', [15.5, 100]],
      ['free', [4, 0]],
    ])

    const filtered = await eventChart(
      client,
      scope,
      { ...query, measure: 'count', filters: [{ property: 'plan', op: 'is', value: 'free' }] },
      'hour',
      1,
    )
    expect(filtered.total).toBe(2)
  })
})
