import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './clickhouse/client'
import { eventAlertValues, productsWithEvent } from './clickhouse/event-alerts'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './clickhouse/events'
import { migrateClickHouse } from './clickhouse/migrate'
import { createDb } from './client'
import {
  deleteEventAlert,
  type EventAlertInput,
  listEventAlerts,
  saveEventAlert,
} from './event-alerts'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004b1'

const input: EventAlertInput = {
  projectId: null,
  name: 'Failed tool calls',
  event: 'tool_called',
  filters: [{ property: 'outcome', op: 'is', value: 'failed' }],
  measure: 'count',
  measureProperty: null,
  comparison: 'at_least',
  threshold: 1,
  windowMinutes: 60,
  level: 'emergency',
  enabled: true,
}

describe.skipIf(!url)('event alerts (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('event_alert').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Alert Shop' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('event_alert').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('saves, lists by product, switches off and deletes', async () => {
    const all = await saveEventAlert(db, org, input, null)
    const own = await saveEventAlert(
      db,
      org,
      { ...input, name: 'No payments', projectId: product, comparison: 'fewer_than' },
      null,
    )
    expect(own).toBeTruthy()
    const listed = await listEventAlerts(db, org, product)
    expect(listed.map((a) => a.name)).toEqual(['Failed tool calls', 'No payments'])
    expect(listed[0]?.filters).toEqual(input.filters)
    const at = new Date('2026-11-29T12:00:00Z')
    await saveEventAlert(db, org, { ...input, enabled: false }, null, all ?? '', at)
    const workerSees = (await listEventAlerts(db, null)).filter((a) => a.orgId === org)
    expect(workerSees.map((a) => a.name)).toEqual(['No payments'])
    expect(await deleteEventAlert(db, org, own ?? '')).toBe(true)
    expect(await saveEventAlert(db, org, input, null, own ?? '')).toBeNull()
  })
})

describe.skipIf(!chUrl)('event alert queries (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(chUrl ?? '')
  const project = '00000000-0000-4000-8000-0000000004b2'
  const other = '00000000-0000-4000-8000-0000000004b3'
  const T = new Date('2026-11-29T12:00:00Z')
  let n = 0
  const row = (minutes: number, props: Record<string, unknown>, p = project, bot = 0): EventRow => {
    const time = new Date(T.getTime() + minutes * 60_000)
    return {
      org_id: org,
      project_id: p,
      source_id: NO_SOURCE,
      uuid: `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`,
      timestamp: toClickHouseTime(time),
      received_at: toClickHouseTime(time),
      event: 'tool_called',
      distinct_id: 'a',
      session_id: '',
      properties: JSON.stringify(props),
      visitor_id: '',
      is_bot: bot,
    }
  }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` })
    await insertEvents(client, [
      row(-50, { outcome: 'failed', ms: 1200 }),
      row(-40, { outcome: 'failed', ms: '300' }),
      row(-30, { outcome: 'ok', ms: 100 }),
      row(-20, { outcome: 'failed', ms: 900 }, project, 1),
      row(-90, { outcome: 'failed', ms: 50 }),
      row(-10, { outcome: 'failed', ok: false }, other),
    ])
  })

  it('counts and sums the filtered event per product, people only', async () => {
    const from = new Date(T.getTime() - 60 * 60_000)
    const alert = {
      orgId: org,
      event: 'tool_called',
      filters: [{ property: 'outcome', op: 'is' as const, value: 'failed' }],
      measure: 'count' as const,
      measureProperty: null,
    }
    const counted = await eventAlertValues(client, alert, [project, other], from, T)
    expect(counted.find((v) => v.projectId === project)?.value).toBe(2)
    expect(counted.find((v) => v.projectId === other)?.value).toBe(1)
    const summed = await eventAlertValues(
      client,
      { ...alert, measure: 'sum', measureProperty: 'ms' },
      [project],
      from,
      T,
    )
    // 1200 and "300": a number sent as text still adds.
    expect(summed[0]?.value).toBe(1500)
    const slow = await eventAlertValues(
      client,
      { ...alert, filters: [{ property: 'ms', op: 'gt', value: '500' }] },
      [project],
      from,
      T,
    )
    expect(slow[0]?.value).toBe(1)
    const booleans = await eventAlertValues(
      client,
      { ...alert, filters: [{ property: 'ok', op: 'is', value: 'false' }] },
      [other],
      from,
      T,
    )
    expect(booleans[0]?.value).toBe(1)
    expect(
      (await productsWithEvent(client, org, [project, other], 'tool_called', from)).sort(),
    ).toEqual([project, other].sort())
  })
})
