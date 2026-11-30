import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import {
  deleteStoreRows,
  insertStoreRows,
  type StoreRowInput,
  storeBreakdown,
  storeDays,
  storeReportNames,
} from './stores'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007a1'
const connection = '00000000-0000-4000-8000-0000000007a2'
const ENG = 'App Store Discovery and Engagement Standard'
const DL = 'App Downloads Standard'

describe.skipIf(!chUrl)('store rows (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const row = (extra: Partial<StoreRowInput>): StoreRowInput => ({
    org_id: org,
    connection_id: connection,
    app_id: '111',
    report: ENG,
    category: 'APP_STORE_ENGAGEMENT',
    instance: 'i1',
    processing_date: '2026-11-28',
    date: '2026-11-27',
    row: 0,
    dims: { Event: 'Impression', Territory: 'BR' },
    metrics: { Counts: 10 },
    imported_at: '2026-11-28 10:00:00.000',
    ...extra,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM store_rows WHERE org_id = '${org}'` })
  })
  afterAll(async () => {
    await deleteStoreRows(client, org, connection)
    await client.close()
  })

  it('counts each day once, from its newest delivery', async () => {
    await insertStoreRows(client, [
      // First delivery of the 27th.
      row({ row: 0, metrics: { Counts: 10 } }),
      row({ row: 1, dims: { Event: 'Page view', Territory: 'BR' }, metrics: { Counts: 4 } }),
      // A newer delivery brings the 27th again, complete, and the 28th.
      row({ instance: 'i2', processing_date: '2026-11-29', row: 0, metrics: { Counts: 12 } }),
      row({
        instance: 'i2',
        processing_date: '2026-11-29',
        row: 1,
        dims: { Event: 'Page view', Territory: 'US' },
        metrics: { Counts: 5 },
      }),
      row({
        instance: 'i2',
        processing_date: '2026-11-29',
        row: 2,
        date: '2026-11-28',
        metrics: { Counts: 7 },
      }),
      // The same file read twice: replaced, not added.
      row({
        instance: 'i2',
        processing_date: '2026-11-29',
        row: 2,
        date: '2026-11-28',
        metrics: { Counts: 7 },
        imported_at: '2026-11-29 10:00:00.000',
      }),
      row({
        report: DL,
        category: 'APP_STORE_COMMERCE',
        instance: 'd1',
        dims: {
          'Download Type': 'First-time download',
          Territory: 'BR',
          'Source Type': 'App Store search',
        },
        metrics: { Counts: 3 },
      }),
      row({
        report: DL,
        category: 'APP_STORE_COMMERCE',
        instance: 'd1',
        row: 1,
        dims: { 'Download Type': 'Auto-update', Territory: 'BR' },
        metrics: { Counts: 50 },
      }),
    ])
    expect(await storeReportNames(client, org, ['111'])).toEqual([DL, ENG])
    const scope = { orgId: org, appIds: ['111'], from: '2026-11-27', to: '2026-11-28' }
    const days = await storeDays(client, scope, {
      engagement: ENG,
      downloads: DL,
      sessions: '',
      installs: '',
      crashes: '',
    })
    expect(days.map((d) => [d.day, d.impressions, d.pageViews, d.firstDownloads])).toEqual([
      ['2026-11-27', 12, 5, 3],
      ['2026-11-28', 7, 0, 0],
    ])
    const places = await storeBreakdown(client, scope, {
      report: DL,
      by: 'Territory',
      metrics: ['Counts'],
      only: { column: 'Download Type', values: ['First-time download', 'Redownload'] },
    })
    expect(places).toEqual([{ value: 'BR', totals: [3] }])
  })
})
