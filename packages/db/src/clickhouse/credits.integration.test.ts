import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { creditStats } from './credits'
import { insertEvents, toClickHouseTime } from './events'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000053d1'
const project = '00000000-0000-4000-8000-0000000053d2'

const event = (at: string, distinct: string, properties: Record<string, unknown>) => ({
  org_id: org,
  project_id: project,
  source_id: '00000000-0000-0000-0000-000000000000',
  uuid: randomUUID(),
  timestamp: toClickHouseTime(new Date(at)),
  received_at: toClickHouseTime(new Date(at)),
  event: 'generation',
  distinct_id: distinct,
  session_id: '',
  properties: JSON.stringify(properties),
})

describe.skipIf(!chUrl)('credits (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const now = new Date('2026-12-01T00:00:00Z')
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date('2026-11-01T00:00:00Z'),
    to: now,
  }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` })
    await insertEvents(client, [
      // Acme bought 100 before the period and spends through it.
      event('2026-10-20T00:00:00Z', 'p1', {
        $customer: 'acme',
        $credits_added: 100,
        $credits_left: 100,
      }),
      event('2026-11-10T00:00:00Z', 'p1', {
        $customer: 'acme',
        $credits_used: 30,
        $credits_left: 70,
      }),
      event('2026-11-20T00:00:00Z', 'p2', {
        $customer: 'acme',
        $credits_used: 50,
        $credits_left: 20,
      }),
      // Globex spent everything.
      event('2026-11-15T00:00:00Z', 'p3', {
        $customer: 'globex',
        $credits_added: 10,
        $credits_left: 10,
      }),
      event('2026-11-16T00:00:00Z', 'p3', {
        $customer: 'globex',
        $credits_used: 10,
        $credits_left: 0,
      }),
      // A person with no customer, who never says the balance.
      event('2026-11-18T00:00:00Z', 'p4', { $credits_used: 5 }),
      // Other events are not credits.
      event('2026-11-18T00:00:00Z', 'p4', { plan: 'pro' }),
    ])
  })

  afterAll(async () => {
    await client?.close()
  })

  it('sums what was used and added, and the last balance of each holder', async () => {
    const { totals } = await creditStats(client, scope, now)
    expect(totals).toEqual([
      {
        projectId: project,
        used: 95,
        added: 10,
        spenders: 3,
        left: 20,
        holders: 1,
        out: 1,
        low: 1,
      },
    ])
  })

  it('lists who spent most, by customer, with the balance', async () => {
    const { holders } = await creditStats(client, scope, now)
    expect(holders.map((h) => [h.customer, h.used, h.left])).toEqual([
      ['acme', 80, 20],
      ['globex', 10, 0],
      ['', 5, null],
    ])
  })
})
