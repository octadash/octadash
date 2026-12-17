import { personId } from '@octadash/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { erasePerson } from './person'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000009a1'
const project = '00000000-0000-4000-8000-0000000009a2'
const other = '00000000-0000-4000-8000-0000000009a3'
// Recent, so no table's retention drops the rows before the test reads them.
const at = new Date(Date.now() - 3_600_000).toISOString().replace('T', ' ').replace('Z', '')
const TABLES = [
  'events',
  'person_updates',
  'errors',
  'received',
  'logs',
  'spans',
  'metrics',
  'usage_costs',
  'ai_calls',
  'ai_ratings',
]

describe.skipIf(!chUrl)('erasePerson (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const insert = (table: string, values: Record<string, unknown>[]) =>
    client.insert({ table, values, format: 'JSONEachRow' })
  const count = async (table: string, where: string) => {
    const result = await client.query({
      query: `SELECT count() AS n FROM ${table} WHERE org_id = '${org}' AND ${where}`,
      format: 'JSONEachRow',
    })
    const [row] = await result.json<{ n: string }>()
    return Number(row?.n ?? 0)
  }
  const clean = () =>
    Promise.all(
      TABLES.map((t) =>
        client.command({
          query: `ALTER TABLE ${t} DELETE WHERE org_id = '${org}'`,
          clickhouse_settings: { mutations_sync: '1' },
        }),
      ),
    )

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await clean()
    const scope = (p: string) => ({ org_id: org, project_id: p, timestamp: at, retention_days: 30 })
    const ana = personId(project, 'user-42')
    const bia = personId(project, 'user-7')
    await insert('events', [
      { ...scope(project), event: '$pageview', distinct_id: ana },
      { ...scope(project), event: 'signup', distinct_id: ana },
      { ...scope(project), event: '$pageview', distinct_id: bia },
      // The same id in another product is another person there.
      { ...scope(other), event: '$pageview', distinct_id: personId(other, 'user-42') },
    ])
    await insert('person_updates', [
      {
        org_id: org,
        project_id: project,
        person: ana,
        app_id: 'user-42',
        at,
        first_at: at,
        set: { plan: '"pro"' },
      },
      { org_id: org, project_id: project, person: bia, app_id: 'user-7', at, first_at: at },
    ])
    await insert('errors', [
      { ...scope(project), person: 'user-42' },
      { ...scope(project), person: `h:${personId(project, 'ana@example.com')}` },
      { ...scope(project), person: 'user-7' },
    ])
    await insert('received', [
      { ...scope(project), kind: 'posthog', payload: JSON.stringify({ distinct_id: ana }) },
      { ...scope(project), kind: 'posthog', payload: JSON.stringify({ distinct_id: bia }) },
    ])
    await insert('logs', [
      { ...scope(project), body: 'paid', attributes: { 'enduser.id': 'user-42' } },
      // The id in free text or under a name that is not a person stays.
      { ...scope(project), body: 'user-42 paid', attributes: { order: 'user-42' } },
    ])
    await insert('spans', [{ ...scope(project), attributes: { 'user.id': 'user-42' } }])
    await insert('metrics', [{ ...scope(project), attributes: { customer: ana } }])
    await insert('usage_costs', [
      { ...scope(project), customer: 'user-42', amount_micros: 1500 },
      { ...scope(project), customer: 'user-7', amount_micros: 900 },
    ])
    await insert('ai_calls', [
      { ...scope(project), customer: 'user-42', cost_micros: 123 },
      { ...scope(project), person: ana, customer: 'acct-1', cost_micros: 45 },
    ])
    await insert('ai_ratings', [
      { ...scope(project), person: ana, verdict: 0 },
      { ...scope(project), person: bia, verdict: 1 },
    ])
  })
  afterAll(async () => {
    await clean()
    await client.close()
  })

  it('deletes the person in one product and only the id from their costs', async () => {
    const rows = await erasePerson(client, org, project, ' user-42 ', { wait: true })
    expect(rows).toEqual({
      events: 2,
      person_updates: 1,
      errors: 1,
      received: 1,
      logs: 1,
      spans: 1,
      metrics: 1,
      ai_ratings: 1,
      usage_costs: 1,
      ai_calls: 2,
    })
    expect(await count('events', `project_id = '${project}'`)).toBe(1)
    expect(await count('events', `project_id = '${other}'`)).toBe(1)
    expect(await count('person_updates', '1')).toBe(1)
    expect(await count('errors', "person = 'user-7'")).toBe(1)
    expect(await count('received', '1')).toBe(1)
    expect(await count('logs', "body = 'user-42 paid'")).toBe(1)
    expect(await count('logs', '1')).toBe(1)
    expect(await count('spans', '1')).toBe(0)
    expect(await count('metrics', '1')).toBe(0)
    // The money spent stays, without whose it was.
    expect(await count('usage_costs', "customer = '' AND amount_micros = 1500")).toBe(1)
    expect(await count('usage_costs', "customer = 'user-7'")).toBe(1)
    expect(await count('ai_calls', "customer = ''")).toBe(1)
    // The person's AI call loses the person, and keeps another customer it named.
    expect(await count('ai_calls', "person = '' AND customer = 'acct-1'")).toBe(1)
    expect(await count('ai_ratings', '1')).toBe(1)
  })

  it('finds an e-mail kept only as its hash', async () => {
    const rows = await erasePerson(client, org, project, 'ana@example.com', { wait: true })
    expect(rows.errors).toBe(1)
    expect(await count('errors', '1')).toBe(1)
  })

  it('does nothing for an empty id', async () => {
    const rows = await erasePerson(client, org, project, '  ', { wait: true })
    expect(Object.values(rows).every((n) => n === 0)).toBe(true)
  })
})
