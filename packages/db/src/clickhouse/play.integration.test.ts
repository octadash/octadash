import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { migrateClickHouse } from './migrate'
import {
  PLAY_REPORTS,
  playBreakdown,
  playDays,
  playIssues,
  playReviews,
  playVersions,
} from './play'
import { deleteStoreRows, insertStoreRows, type StoreRowInput } from './stores'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007c1'
const connection = '00000000-0000-4000-8000-0000000007c2'
const APP = 'com.example.notes'

describe.skipIf(!chUrl)('Google Play rows (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  let n = 0
  const row = (report: string, extra: Partial<StoreRowInput>): StoreRowInput => ({
    org_id: org,
    connection_id: connection,
    app_id: APP,
    report,
    category: 'PLAY',
    instance: '1764460800000000',
    processing_date: '2026-11-30',
    date: '2026-11-29',
    row: n++,
    dims: {},
    metrics: {},
    imported_at: '2026-11-30 10:00:00.000',
    ...extra,
  })
  const scope = { orgId: org, appIds: [APP], from: '2026-11-01', to: '2026-11-30' }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM store_rows WHERE org_id = '${org}'` })
    const r = PLAY_REPORTS
    await insertStoreRows(client, [
      // An older version of the monthly file, then the newer one: the 29th counts once.
      row(r.funnel, {
        instance: '1764374400000000',
        processing_date: '2026-11-29',
        dims: { 'Country/region': 'BR' },
        metrics: { 'Store listing visitors': 1, 'Store listing acquisitions': 1 },
      }),
      row(r.funnel, {
        dims: { 'Country/region': 'BR' },
        metrics: { 'Store listing visitors': 40, 'Store listing acquisitions': 10 },
      }),
      row(r.funnel, {
        dims: { 'Country/region': 'US' },
        metrics: { 'Store listing visitors': 10, 'Store listing acquisitions': 2 },
      }),
      row(r.sources, {
        dims: { 'Traffic source': 'Google Play search', 'Search term': 'notes' },
        metrics: { 'Store listing visitors': 30, 'Store listing acquisitions': 9 },
      }),
      row(r.installs, {
        metrics: {
          'Daily Device Installs': 12,
          'Daily Device Uninstalls': 3,
          'Active Device Installs': 500,
        },
      }),
      row(r.installsByVersion, {
        dims: { 'App Version Code': '41' },
        metrics: { 'Daily Device Installs': 2, 'Active Device Installs': 100 },
      }),
      row(r.installsByVersion, {
        dims: { 'App Version Code': '42' },
        metrics: { 'Daily Device Installs': 10, 'Active Device Installs': 400 },
      }),
      row(r.crashes, { metrics: { 'Daily Crashes': 4, 'Daily ANRs': 1 } }),
      row(r.crashesByVersion, {
        dims: { 'App Version Code': '42' },
        metrics: { 'Daily Crashes': 4, 'Daily ANRs': 1 },
      }),
      row(r.ratings, { metrics: { 'Total Average Rating': 4.5 } }),
      row(r.ratings, { date: '2026-11-28', metrics: {} }),
      row(r.crashRate, { metrics: { crashRate: 0.02, distinctUsers: 100 } }),
      row(r.crashRateByVersion, {
        dims: { versionCode: '42' },
        metrics: { crashRate: 0.02, distinctUsers: 100 },
      }),
      row(r.anrRate, { metrics: { anrRate: 0.01, distinctUsers: 100 } }),
      row(r.reviews, {
        dims: {
          'Review Submit Date and Time': '2026-11-29T19:00:00Z',
          'Review Text': 'Bom',
          'App Version Name': '1.4.2',
        },
        metrics: { 'Star Rating': 4 },
      }),
      row(r.issues, {
        date: '2026-11-28',
        dims: { issue: 'apps/x/errorIssues/old', type: 'CRASH', cause: 'Old' },
        metrics: { errorReports: 99, users: 9 },
      }),
      row(r.issues, {
        dims: { issue: 'apps/x/errorIssues/1', type: 'CRASH', cause: 'NullPointerException' },
        metrics: { errorReports: 7, users: 3 },
      }),
    ])
  })
  afterAll(async () => {
    await deleteStoreRows(client, org, connection)
    await client.close()
  })

  it('adds a day once, from the newest version of the file', async () => {
    const days = await playDays(client, scope)
    const day = days.find((d) => d.day === '2026-11-29')
    expect(day).toMatchObject({
      visitors: 50,
      acquisitions: 12,
      installs: 12,
      uninstalls: 3,
      activeDevices: 500,
      crashes: 4,
      anrs: 1,
      rating: 4.5,
      reviews: 1,
      stars: 4,
      vitalsUsers: 100,
    })
    expect(day?.crashRate).toBeCloseTo(0.02)
    expect(day?.anrRate).toBeCloseTo(0.01)
    expect(days.find((d) => d.day === '2026-11-28')?.rating).toBeNull()
  })

  it('splits the funnel by country and by source', async () => {
    expect(await playBreakdown(client, scope, 'country')).toEqual([
      { value: 'BR', visitors: 40, acquisitions: 10 },
      { value: 'US', visitors: 10, acquisitions: 2 },
    ])
    expect(await playBreakdown(client, scope, 'source')).toEqual([
      { value: 'Google Play search', visitors: 30, acquisitions: 9 },
    ])
  })

  it('puts installs, crashes and vitals of each version together', async () => {
    const versions = await playVersions(client, scope)
    expect(versions.map((v) => v.version)).toEqual(['42', '41'])
    expect(versions[0]).toMatchObject({
      installs: 10,
      activeDevices: 400,
      crashes: 4,
      anrs: 1,
      users: 100,
    })
    expect(versions[0]?.crashRate).toBeCloseTo(0.02)
    expect(versions[1]?.crashRate).toBeNull()
  })

  it('reads the newest reviews and the newest issues snapshot', async () => {
    expect(await playReviews(client, scope)).toEqual([
      expect.objectContaining({ stars: 4, text: 'Bom', version: '1.4.2' }),
    ])
    expect(await playIssues(client, scope)).toEqual([
      expect.objectContaining({
        cause: 'NullPointerException',
        errorReports: 7,
        day: '2026-11-29',
      }),
    ])
  })
})
