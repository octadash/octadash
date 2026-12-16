import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { type EventRow, insertEvents, NO_SOURCE, toClickHouseTime } from './events'
import { searchVisits } from './seo'

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005e0'

describe.skipIf(!url)('search visits (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client.close()
  })

  it('counts visits from search engines in the last week and in a usual week', async () => {
    const project = crypto.randomUUID()
    const quiet = crypto.randomUUID()
    const now = new Date('2026-12-16T10:00:00Z')
    const view = (daysAgo: number, visitor: string, referrer: string, minutes = 0): EventRow => {
      const at = toClickHouseTime(new Date(now.getTime() - daysAgo * 86_400_000 + minutes * 60_000))
      return {
        org_id: org,
        project_id: project,
        source_id: NO_SOURCE,
        uuid: crypto.randomUUID(),
        timestamp: at,
        received_at: at,
        event: '$pageview',
        distinct_id: '',
        session_id: '',
        properties: '{}',
        visitor_id: visitor,
        referrer_host: referrer,
      }
    }
    await insertEvents(client, [
      // Last week: two visits from search; the second page of a visit keeps its channel.
      view(2, 'a', 'www.google.com'),
      view(2, 'a', 'example.test', 5),
      view(3, 'b', 'www.bing.com'),
      view(3, 'c', ''),
      // The four weeks before: eight from search, a usual week of two.
      ...Array.from({ length: 8 }, (_, i) => view(10 + i * 3, `s${i}`, 'duckduckgo.com')),
      // Today is not a whole day yet: left out.
      view(0, 'd', 'www.google.com', -60),
    ])
    const rows = await searchVisits(client, org, [project, quiet], now)
    expect(rows).toEqual([
      { projectId: project, week: 2, usualWeek: 2 },
      { projectId: quiet, week: 0, usualWeek: 0 },
    ])
  })
})
