import { afterAll, describe, expect, it } from 'vitest'
import { clickReport } from './clicks'
import { createClickHouse } from './client'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { usageEvents } from './usage'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000004c7'

describe.skipIf(!url)('clicks (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('reports the most clicked, rage and dead clicks per page, and keeps them out of events', async () => {
    // A product of its own each run: identical inserts are dropped by ClickHouse.
    const project = crypto.randomUUID()
    const from = new Date('2026-12-10T10:00:00Z')
    let n = 0
    const click = (
      event: string,
      path: string,
      visitor: string,
      properties: Record<string, unknown>,
      over: Partial<EventRow> = {},
    ): EventRow => {
      n += 1
      const at = toClickHouseTime(new Date(from.getTime() + n * 60_000))
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event,
        distinct_id: '',
        session_id: `s-${visitor}`,
        properties: JSON.stringify(properties),
        visitor_id: visitor,
        path,
        is_bot: 0,
        ...over,
      }
    }
    const buy = { $el_text: 'Buy', $selector: 'button#buy' }
    const help = { $el_text: 'Help', $selector: 'a.nav', $href: 'https://pagebird.com/help' }
    const banner = { $el_text: 'Free shipping', $selector: 'p.banner' }
    await insertEvents(client, [
      click('$autocapture', '/pricing', 'a', buy),
      click('$autocapture', '/pricing', 'b', buy),
      click('$autocapture', '/pricing', 'b', buy),
      click('$autocapture', '/', 'a', help),
      click('$rageclick', '/pricing', 'a', buy),
      click('$dead_click', '/', 'c', banner),
      click('$dead_click', '/', 'd', banner),
      click('$autocapture', '/', 'bot', help, { is_bot: 1 }),
      click('signed_up', '/', 'a', {}),
    ])
    const scope = {
      orgId: org,
      projectIds: [project],
      from,
      to: new Date(from.getTime() + 86_400_000),
    }
    const report = await clickReport(client, scope)
    expect(report.totals).toEqual({ clicks: 4, rage: 1, dead: 2, visitors: 4 })
    expect(report.pages).toEqual([
      { path: '/pricing', clicks: 3, rage: 1, dead: 0 },
      { path: '/', clicks: 1, rage: 0, dead: 2 },
    ])
    expect(report.top).toEqual([
      {
        path: '/pricing',
        selector: 'button#buy',
        text: 'Buy',
        href: '',
        clicks: 3,
        visitors: 2,
        sessions: 2,
      },
      {
        path: '/',
        selector: 'a.nav',
        text: 'Help',
        href: 'https://pagebird.com/help',
        clicks: 1,
        visitors: 1,
        sessions: 1,
      },
    ])
    expect(report.rage.map((r) => [r.path, r.text, r.clicks])).toEqual([['/pricing', 'Buy', 1]])
    expect(report.dead.map((r) => [r.path, r.text, r.clicks, r.sessions])).toEqual([
      ['/', 'Free shipping', 2, 2],
    ])

    // One page: its elements only; the pages list keeps every page.
    const one = await clickReport(client, { ...scope, path: '/' })
    expect(one.top.map((r) => r.path)).toEqual(['/'])
    expect(one.rage).toEqual([])
    expect(one.pages[0]?.path).toBe('/')
    expect(one.pages).toHaveLength(2)

    // Clicks are not the app's events.
    expect((await usageEvents(client, scope)).map((e) => e.event)).toEqual(['signed_up'])
    expect(await clickReport(client, { ...scope, projectIds: [] })).toMatchObject({ top: [] })
  })
})
