import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import { searchConsoleSummary } from './search-console'
import { deleteStoreRows, insertStoreRows, type StoreRowInput } from './stores'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007e1'
const connection = '00000000-0000-4000-8000-0000000007e2'
const SITE = 'sc-domain:example.com'

describe.skipIf(!chUrl)('Search Console rows (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  let n = 0
  const row = (
    report: string,
    date: string,
    metrics: Record<string, number>,
    dims: Record<string, string> = {},
    instance = 'sc-2026-12-16',
  ): StoreRowInput => ({
    org_id: org,
    connection_id: connection,
    app_id: SITE,
    report,
    category: 'SEARCH_CONSOLE',
    instance,
    processing_date: instance.slice(3),
    date,
    row: n++,
    dims,
    metrics,
    imported_at: '2026-12-16 10:00:00.000',
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await deleteStoreRows(client, org, connection)
  })
  afterAll(async () => {
    await deleteStoreRows(client, org, connection)
    await client.close()
  })

  it('sums the last days against the days before, with position by impressions', async () => {
    expect((await searchConsoleSummary(client, org, [SITE], 2)).through).toBeNull()
    await insertStoreRows(client, [
      // Before: 2 days.
      row('search_days', '2026-12-10', { clicks: 1, impressions: 100, position: 10 }),
      row('search_days', '2026-12-11', { clicks: 1, impressions: 100, position: 10 }),
      // The period: an older delivery of the 12th is replaced by the newer one.
      row(
        'search_days',
        '2026-12-12',
        { clicks: 99, impressions: 999, position: 1 },
        {},
        'sc-2026-12-14',
      ),
      row('search_days', '2026-12-12', { clicks: 6, impressions: 100, position: 4 }),
      row('search_days', '2026-12-13', { clicks: 4, impressions: 300, position: 8 }),
      row(
        'search_queries',
        '2026-12-12',
        { clicks: 3, impressions: 50, position: 2 },
        { query: 'notes app' },
      ),
      row(
        'search_queries',
        '2026-12-13',
        { clicks: 2, impressions: 50, position: 4 },
        { query: 'notes app' },
      ),
      row(
        'search_queries',
        '2026-12-13',
        { clicks: 1, impressions: 80, position: 9 },
        { query: 'free notes' },
      ),
      row(
        'search_pages',
        '2026-12-13',
        { clicks: 4, impressions: 300, position: 8 },
        { page: 'https://example.com/' },
      ),
    ])
    const s = await searchConsoleSummary(client, org, [SITE], 2)
    expect(s.through).toBe('2026-12-13')
    expect(s.from).toBe('2026-12-12')
    expect(s.period).toEqual({
      clicks: 10,
      impressions: 400,
      ctr: 10 / 400,
      position: (400 + 2400) / 400,
    })
    expect(s.before).toEqual({ clicks: 2, impressions: 200, ctr: 0.01, position: 10 })
    expect(s.daily).toEqual([
      { day: '2026-12-12', clicks: 6, impressions: 100 },
      { day: '2026-12-13', clicks: 4, impressions: 300 },
    ])
    expect(s.queries.map((q) => [q.key, q.clicks, q.impressions, q.position])).toEqual([
      ['notes app', 5, 100, 3],
      ['free notes', 1, 80, 9],
    ])
    expect(s.pages[0]?.key).toBe('https://example.com/')
  })
})
