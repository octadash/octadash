import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { eventBreakdown, eventProperties } from './event-breakdown'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { usageClients, usageTotals } from './usage'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004c1'

describe.skipIf(!url)('event breakdown (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('counts an event per hour, filtered and split by a property', async () => {
    // A product of its own each run: identical inserts are dropped by ClickHouse.
    const project = crypto.randomUUID()
    const from = new Date('2026-11-28T10:00:00Z')
    const to = new Date('2026-11-28T13:00:00Z')
    let n = 0
    const event = (
      minutes: number,
      properties: Record<string, unknown>,
      over: Partial<EventRow> = {},
    ): EventRow => {
      const at = toClickHouseTime(new Date(from.getTime() + minutes * 60_000))
      n += 1
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event: 'call_ended',
        distinct_id: `person-${n % 3}`,
        session_id: '',
        properties: JSON.stringify(properties),
        ...over,
      }
    }
    await insertEvents(client, [
      event(5, { outcome: 'answered', tool: 'calendar', duration: 30 }),
      event(10, { outcome: 'answered', tool: 'calendar' }),
      event(70, { outcome: 'failed', reason: 'timeout' }),
      event(75, { outcome: 'failed', reason: 'busy' }),
      event(80, { outcome: 'failed', reason: 'timeout' }),
      event(130, { outcome: 'voicemail' }),
      event(135, { tool: 'calendar' }),
      event(140, { outcome: true }),
      // Not counted: a bot, another event, outside the period.
      event(20, { outcome: 'failed' }, { is_bot: 1 }),
      event(20, { outcome: 'failed' }, { event: 'call_started' }),
      event(200, { outcome: 'failed' }),
    ])
    const scope = { orgId: org, projectIds: [project], from, to, timeZone: 'UTC' }

    const whole = await eventBreakdown(
      client,
      scope,
      { event: 'call_ended', filters: [], by: null },
      'hour',
    )
    expect(whole.count).toBe(8)
    expect(whole.people).toBe(3)
    expect(whole.values).toEqual([])
    expect(whole.lines).toHaveLength(1)
    expect(whole.lines[0]?.points.map((p) => [p.at.toISOString(), p.count])).toEqual([
      ['2026-11-28T10:00:00.000Z', 2],
      ['2026-11-28T11:00:00.000Z', 3],
      ['2026-11-28T12:00:00.000Z', 3],
    ])

    const split = await eventBreakdown(
      client,
      scope,
      { event: 'call_ended', filters: [], by: 'outcome' },
      'hour',
      { lines: 2, values: 2 },
    )
    expect(split.values.map((v) => [v.value, v.count])).toEqual([
      ['failed', 3],
      ['answered', 2],
    ])
    // voicemail, the one without outcome and `true` add up to "other".
    expect(split.other).toEqual({ count: 3, people: 3 })
    expect(
      split.lines.map((l) => [l.value, l.other ?? false, l.points.map((p) => p.count)]),
    ).toEqual([
      ['failed', false, [0, 3, 0]],
      ['answered', false, [2, 0, 0]],
      [null, true, [0, 0, 3]],
    ])

    const all = await eventBreakdown(
      client,
      scope,
      { event: 'call_ended', filters: [], by: 'outcome' },
      'hour',
    )
    // Missing stays apart from a value; a boolean reads as its JSON.
    expect(all.values.map((v) => v.value).sort()).toEqual(
      [null, 'answered', 'failed', 'true', 'voicemail'].sort(),
    )
    expect(all.other).toBeNull()

    // The list names more values than the chart draws.
    const wide = await eventBreakdown(
      client,
      scope,
      { event: 'call_ended', filters: [], by: 'outcome' },
      'hour',
      { lines: 1, values: 3 },
    )
    expect(wide.values.map((v) => v.value)).toEqual(['failed', 'answered', null])
    expect(wide.other?.count).toBe(2)
    expect(wide.lines.map((l) => [l.value, l.other ?? false])).toEqual([
      ['failed', false],
      [null, true],
    ])
    expect(wide.lines[1]?.points.map((p) => p.count)).toEqual([2, 0, 3])

    const failed = await eventBreakdown(
      client,
      scope,
      {
        event: 'call_ended',
        filters: [{ property: 'outcome', op: 'is', value: 'failed' }],
        by: 'reason',
      },
      'hour',
    )
    expect(failed.count).toBe(3)
    expect(failed.values.map((v) => [v.value, v.count])).toEqual([
      ['timeout', 2],
      ['busy', 1],
    ])

    const none = await eventBreakdown(
      client,
      scope,
      { event: 'never_sent', filters: [], by: 'outcome' },
      'hour',
    )
    expect(none).toEqual({ count: 0, people: 0, values: [], other: null, lines: [] })

    const keys = await eventProperties(client, scope, 'call_ended')
    expect(keys.map((k) => [k.key, k.count])).toEqual([
      ['outcome', 7],
      ['reason', 3],
      ['tool', 3],
      ['duration', 1],
    ])
  })

  it('splits and filters actions by where they came from (client)', async () => {
    const project = crypto.randomUUID()
    const from = new Date('2026-11-28T10:00:00Z')
    const to = new Date('2026-11-28T11:00:00Z')
    let n = 0
    const event = (name: string, properties: Record<string, unknown>): EventRow => {
      n += 1
      const at = toClickHouseTime(new Date(from.getTime() + n * 60_000))
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event: name,
        distinct_id: `person-${n % 2}`,
        session_id: '',
        properties: JSON.stringify(properties),
      }
    }
    await insertEvents(client, [
      event('note_saved', { client: 'web' }),
      event('note_saved', { client: 'web' }),
      event('note_saved', { client: 'ios', $client_inferred: true }),
      event('note_saved', {}),
      // Not actions: a page view and an SDK event.
      event('$pageview', { client: 'web' }),
      event('$cost', { client: 'api' }),
    ])
    const scope = { orgId: org, projectIds: [project], from, to, timeZone: 'UTC' }
    const signups = { names: [], custom: [] }

    expect(await usageClients(client, { ...scope, client: 'ios' })).toEqual([
      { client: 'web', count: 2, people: 2, inferred: 0 },
      { client: '', count: 1, people: 1, inferred: 0 },
      { client: 'ios', count: 1, people: 1, inferred: 1 },
    ])
    const ios = await eventBreakdown(
      client,
      { ...scope, client: 'ios' },
      { event: 'note_saved', filters: [], by: null },
      'hour',
    )
    expect(ios.count).toBe(1)
    const notSaid = await eventBreakdown(
      client,
      { ...scope, client: '' },
      { event: 'note_saved', filters: [], by: null },
      'hour',
    )
    expect(notSaid.count).toBe(1)
    const all = await usageTotals(client, scope, signups, [])
    const web = await usageTotals(client, { ...scope, client: 'web' }, signups, [])
    expect([all.active, web.active]).toEqual([2, 2])

    const keys = await eventProperties(client, scope, 'note_saved')
    expect(keys[0]?.key).toBe('client')
  })
})
