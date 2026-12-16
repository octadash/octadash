import { randomUUID } from 'node:crypto'
import { createLogger, encryptSecret } from '@octadash/core'
import {
  createConnection,
  createDb,
  createProject,
  importedInstances,
  listConnectionApps,
  migrateToLatest,
  type StoreRowInput,
  setStoreAppProduct,
} from '@octadash/db'
import { type SearchConsole, type StoreRow, searchConsole } from '@octadash/integrations'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSearchConsole, pacificDay, searchConsoleConfig } from './search-console'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000007d1'
const secret = 'c'.repeat(64)
const log = createLogger('test', 'silent')

describe('Search Console worker', () => {
  it('opens the key file and counts days in Pacific time', () => {
    const row = { secrets: JSON.stringify({ serviceAccount: encryptSecret('{"a":1}', secret) }) }
    expect(searchConsoleConfig(row, secret)).toEqual({ serviceAccount: '{"a":1}' })
    // 05:00 UTC is still the day before in Los Angeles.
    expect(pacificDay(new Date('2026-12-16T05:00:00Z'))).toBe('2026-12-15')
    expect(pacificDay(new Date('2026-12-16T12:00:00Z'), 1)).toBe('2026-12-15')
  })
})

describe.skipIf(!url)('Search Console sync (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const conn = randomUUID()
  let product = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Search Notes' })).id
    await createConnection(db, org, conn, {
      integration: 'search-console',
      name: 'Google Search Console',
      secrets: JSON.stringify({ serviceAccount: encryptSecret('{}', secret) }),
      keyHint: 'octadash@example.iam.gserviceaccount.com',
      webhookToken: randomUUID().replaceAll('-', ''),
    })
  })
  afterAll(async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('lists the sites, reads only those with a product, days then splits once', async () => {
    const kept: StoreRowInput[] = []
    const asked: string[] = []
    const day = (date: string, clicks: number): StoreRow => ({
      date,
      dims: {},
      metrics: { clicks, impressions: clicks * 10, ctr: 0.1, position: 5 },
    })
    const platform: SearchConsole = {
      ...searchConsole,
      sites: async () => [
        { siteUrl: 'sc-domain:example.com', permission: 'siteRestrictedUser' },
        { siteUrl: 'https://blog.example.com/', permission: 'siteOwner' },
      ],
      days: async (_c, _x, site, from, to) => {
        asked.push(`days ${site} ${from} ${to}`)
        return [day('2026-12-12', 4), day('2026-12-13', 6)]
      },
      split: async (_c, _x, site, date, report) => {
        asked.push(`${report} ${site} ${date}`)
        return report === 'queries'
          ? [{ date, dims: { query: 'notes app' }, metrics: { clicks: 2, impressions: 9 } }]
          : []
      },
    }
    const at = new Date('2026-12-16T12:00:00Z')
    const sync = () =>
      createSearchConsole({
        db,
        clickhouse: {} as never,
        secret,
        log,
        now: () => at,
        platform,
        keep: async (rows) => {
          kept.push(...rows)
        },
      }).sync(conn)

    await sync()
    const sites = await listConnectionApps(db, conn)
    expect(sites.map((s) => [s.id, s.name])).toEqual([
      ['https://blog.example.com/', 'blog.example.com'],
      ['sc-domain:example.com', 'example.com'],
    ])
    // No product yet: nothing read.
    expect(asked).toEqual([])

    await setStoreAppProduct(db, org, conn, ['sc-domain:example.com'], product)
    await sync()
    expect(asked[0]).toBe('days sc-domain:example.com 2025-08-17 2026-12-16')
    expect(asked.filter((a) => a.startsWith('queries'))).toEqual([
      'queries sc-domain:example.com 2026-12-13',
      'queries sc-domain:example.com 2026-12-12',
    ])
    expect(kept.filter((r) => r.report === 'search_days').map((r) => r.date)).toEqual([
      '2026-12-12',
      '2026-12-13',
    ])
    expect(kept.find((r) => r.report === 'search_queries')).toMatchObject({
      app_id: 'sc-domain:example.com',
      dims: { query: 'notes app' },
      instance: 'sc-2026-12-16',
    })
    const done = await importedInstances(db, conn, 'sc-domain:example.com')
    expect(done.has('sc:search_pages:2026-12-12')).toBe(true)
    const [site] = (await listConnectionApps(db, conn)).filter((s) => s.projectId)
    expect(site?.dataThrough).toBe('2026-12-13')

    // The next run reads only the recent days, keeps nothing unchanged, splits nothing again.
    asked.length = 0
    kept.length = 0
    await sync()
    expect(asked).toEqual(['days sc-domain:example.com 2026-12-06 2026-12-16'])
    expect(kept).toEqual([])
  })
})
