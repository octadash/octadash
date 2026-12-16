import { afterAll, describe, expect, it } from 'vitest'
import { parsePlausible } from '../traffic-import'
import { createClickHouse } from './client'
import { insertEvents, toClickHouseTime } from './events'
import { deleteImportedTraffic, firstPageviewDay, insertImportedTraffic } from './imported-traffic'
import { migrateClickHouse } from './migrate'
import {
  importedTotals,
  trafficBreakdown,
  trafficDistinct,
  trafficEngagement,
  trafficLists,
  trafficSeries,
  trafficSummary,
  trafficTotalsAndSeries,
} from './traffic'

const url = process.env.CLICKHOUSE_URL

describe.skipIf(!url)('imported traffic (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  const org = crypto.randomUUID()
  const site = crypto.randomUUID()
  const importId = crypto.randomUUID()

  afterAll(async () => {
    await client.command({ query: `DELETE FROM events WHERE org_id = '${org}'` }).catch(() => {})
    await client
      .command({ query: `DELETE FROM imported_traffic WHERE org_id = '${org}'` })
      .catch(() => {})
    await client.close()
  })

  it('adds the imported days to the numbers while nothing but products filters them', async () => {
    await migrateClickHouse(url ?? '')
    // Recent days: the events table forgets old rows on its own.
    const start = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 10 * 86_400_000)
    const day = (n: number) => new Date(start.getTime() + n * 86_400_000).toISOString().slice(0, 10)
    const compact = (n: number) => day(n).replaceAll('-', '')
    const at = toClickHouseTime(new Date(start.getTime() + 4 * 86_400_000 + 12 * 3_600_000))
    const view = (visitor: string, path: string, extra = {}) => ({
      org_id: org,
      project_id: site,
      source_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      timestamp: at,
      received_at: at,
      event: '$pageview',
      distinct_id: '',
      session_id: '',
      properties: '{}',
      visitor_id: visitor,
      path,
      is_bot: 0,
      ...extra,
    })
    await insertEvents(client, [
      view('a', '/', { referrer_host: 'google.com' }),
      view('a', '/pricing'),
      view('b', '/blog'),
    ])
    expect(await firstPageviewDay(client, org, site, 'UTC')).toBe(day(4))

    const parsed = parsePlausible([
      {
        name: `imported_visitors_${compact(0)}_${compact(1)}.csv`,
        text: `date,visitors,pageviews,bounces,visits,visit_duration\n${day(0)},10,25,4,12,600\n${day(1)},8,20,3,9,450\n`,
      },
      {
        name: `imported_sources_${compact(0)}_${compact(1)}.csv`,
        text: `date,source,referrer,utm_source,utm_medium,utm_campaign,utm_content,utm_term,pageviews,visitors,visits,visit_duration,bounces\n${day(0)},Google,,,,,,,9,4,5,120,2\n${day(1)},Direct / None,,,,,,,11,6,7,80,1\n`,
      },
      {
        name: `imported_pages_${compact(0)}_${compact(1)}.csv`,
        text: `date,hostname,page,visits,visitors,pageviews\n${day(0)},example.com,/,8,7,12\n${day(0)},example.com,/old,2,2,3\n`,
      },
    ])
    if ('kind' in parsed) throw new Error(parsed.kind)
    await insertImportedTraffic(client, { orgId: org, projectId: site, importId }, parsed.rows)

    const scope = {
      orgId: org,
      projectIds: [site],
      from: start,
      to: new Date(start.getTime() + 7 * 86_400_000),
      timeZone: 'UTC',
      imported: true,
    }
    expect(await trafficSummary(client, scope)).toEqual({ pageviews: 48, visitors: 20, bots: 0 })
    expect(await trafficSummary(client, { ...scope, imported: false })).toMatchObject({
      pageviews: 3,
    })
    expect(await importedTotals(client, scope)).toEqual(
      new Map([[site, { pageviews: 45, visitors: 18, visits: 21, bounces: 7 }]]),
    )
    const engaged = await trafficEngagement(client, scope)
    expect(engaged).toMatchObject({ visits: 23, bounces: 8 })

    const series = await trafficSeries(client, scope, 'day')
    expect(series.map((p) => p.pageviews)).toEqual([25, 20, 0, 0, 3, 0, 0])

    const sources = await trafficBreakdown(client, scope, 'source')
    expect(sources).toEqual([
      expect.objectContaining({ value: '', pageviews: 12, visitors: 7 }),
      expect.objectContaining({ value: 'google.com', pageviews: 11, visitors: 5 }),
    ])
    const channels = await trafficBreakdown(client, scope, 'channel')
    expect(channels.find((r) => r.value === 'search')).toMatchObject({ visitors: 5 })
    const pages = await trafficBreakdown(client, scope, 'page', { search: 'o' })
    expect(pages.map((r) => r.value)).toEqual(['/old', '/blog'])
    expect(await trafficDistinct(client, scope, 'page')).toBe(4)

    // The Traffic page reads the same numbers in fewer queries.
    const both = await trafficTotalsAndSeries(client, scope, 'day')
    expect(both.summary).toEqual({ pageviews: 48, visitors: 20, bots: 0 })
    expect(both.series.map((p) => p.pageviews)).toEqual([25, 20, 0, 0, 3, 0, 0])
    const lists = await trafficLists(client, scope, { source: 10, page: 10 })
    expect(lists.source?.rows).toEqual(sources)
    expect(lists.page?.total).toBe(4)

    // Filtered by source, the export has nothing to give: only Octadash's own visits.
    const filtered = {
      ...scope,
      filters: [{ dimension: 'source' as const, value: 'google.com' }],
    }
    expect(await trafficSummary(client, filtered)).toMatchObject({ pageviews: 2, visitors: 1 })
    const byProduct = {
      ...scope,
      filters: [{ dimension: 'product' as const, value: site }],
    }
    expect((await trafficSummary(client, byProduct)).pageviews).toBe(48)

    await deleteImportedTraffic(client, org, importId)
    expect((await trafficSummary(client, scope)).pageviews).toBe(3)
  })
})
