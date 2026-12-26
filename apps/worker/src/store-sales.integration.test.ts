import { randomUUID } from 'node:crypto'
import { createLogger, encryptSecret } from '@octadash/core'
import {
  addStoreVendor,
  createClickHouse,
  createConnection,
  createDb,
  createProject,
  deleteConnectionData,
  deleteStoreRows,
  listConnectionApps,
  listConnectionProjects,
  listProjectAreas,
  listStoreVendors,
  migrateClickHouse,
  migrateToLatest,
  removeStoreVendor,
  saveStoreApps,
  setConnectionProject,
  setStoreAppProduct,
} from '@octadash/db'
import { appStoreConnect, type StorePlatform, type StoreRow } from '@octadash/integrations'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appOfSale, createStoreSales, daysToRead, vendorDue } from './store-sales'

const url = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007e1'
const secret = 'e'.repeat(64)
const log = createLogger('test', 'silent')
const NOW = new Date('2026-12-26T15:00:00Z')

describe('App Store sales worker', () => {
  it('asks the last week always and older days once', () => {
    const all = daysToRead(NOW, new Set())
    expect(all).toHaveLength(364)
    expect(all.slice(0, 2)).toEqual(['2026-12-25', '2026-12-24'])
    expect(daysToRead(NOW, new Set(all))).toEqual(all.slice(0, 7))
  })

  it('reads every three hours, sooner after a failure', () => {
    const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
    expect(vendorDue({ readAt: null, error: null }, NOW)).toBe(true)
    expect(vendorDue({ readAt: ago(60), error: null }, NOW)).toBe(false)
    expect(vendorDue({ readAt: ago(60), error: 'down' }, NOW)).toBe(true)
    expect(vendorDue({ readAt: ago(181), error: null }, NOW)).toBe(true)
  })

  it('finds the app of a sale by its id or, in-app, by its SKU', () => {
    const apps = [
      { id: '1', sku: 'A' },
      { id: '2', sku: 'B' },
    ]
    const row = (dims: Record<string, string>): StoreRow => ({ date: '', dims, metrics: {} })
    expect(appOfSale(row({ 'Apple Identifier': '2', 'Parent Identifier': '' }), apps)).toBe('2')
    expect(appOfSale(row({ 'Apple Identifier': '9', 'Parent Identifier': 'A' }), apps)).toBe('1')
    expect(appOfSale(row({ 'Apple Identifier': '9' }), apps)).toBe('')
  })
})

describe.skipIf(!url || !chUrl)('App Store sales into Money (needs both databases)', () => {
  const { db, pool } = createDb(url ?? '', { max: 4 })
  const clickhouse = chUrl ? createClickHouse(chUrl) : (undefined as never)
  const conn = randomUUID()
  const cat = randomUUID()
  let paid = ''
  let other = ''
  let clock = NOW

  const sale = (
    id: string,
    price: number,
    proceeds: number,
    dims: Record<string, string> = {},
    units = 1,
  ): StoreRow => ({
    date: '2026-12-21',
    dims: {
      Title: 'Paid App',
      'Product Type Identifier': '1',
      'Customer Currency': 'USD',
      'Country Code': 'US',
      'Currency of Proceeds': 'USD',
      'Apple Identifier': id,
      'Parent Identifier': '',
      ...dims,
    },
    metrics: { Units: units, 'Customer Price': price, 'Developer Proceeds': proceeds },
  })
  const report: Record<string, StoreRow[]> = {
    '80000001 2026-12-21': [
      sale('111', 5.99, 4.2),
      sale('999', 2.99, 2.1, {
        'Product Type Identifier': 'IA1',
        'Parent Identifier': 'PAID',
        Title: 'Gold',
      }),
      sale('111', 0, 0, {}, 40),
    ],
    '80000002 2026-12-20': [sale('222', 9.99, 7)],
  }
  let calls = 0
  const platform: StorePlatform = {
    ...appStoreConnect,
    salesDay: async (_c, _x, vendor, day) => {
      calls++
      if (vendor === '80000009') throw new Error('Refused: no such vendor')
      return report[`${vendor} ${day}`] ?? []
    },
  }
  const revenuecat = (async (input: string) =>
    new Response(
      JSON.stringify(
        String(input).includes('/apps')
          ? {
              items: [
                {
                  id: 'app_ios',
                  name: 'Paid',
                  type: 'app_store',
                  app_store: { bundle_id: 'com.example.paid' },
                },
              ],
              next_page: null,
            }
          : { items: [{ id: 'proj1', name: 'Example' }], next_page: null },
      ),
      { status: 200 },
    )) as typeof fetch
  const sales = createStoreSales({
    db,
    clickhouse,
    secret,
    log,
    platform: () => platform,
    now: () => clock,
    fetch: revenuecat,
  })
  const payments = async () => {
    const result = await clickhouse.query({
      query: `SELECT toString(project_id) AS project, status, amount, refunded, fee, plan
        FROM payments FINAL WHERE org_id = '${org}' ORDER BY amount`,
      format: 'JSONEachRow',
    })
    return (await result.json<Record<string, string>>()).map((r) => [
      r.project === paid ? 'paid' : r.project === other ? 'other' : r.project,
      r.status,
      Number(r.amount),
      Number(r.refunded),
      Number(r.fee),
    ])
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await migrateClickHouse(chUrl ?? '')
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    for (const table of ['payments', 'store_rows'])
      await clickhouse.command({ query: `DELETE FROM ${table} WHERE org_id = '${org}'` })
    paid = (await createProject(db, org, { name: 'Paid' })).id
    other = (await createProject(db, org, { name: 'Other' })).id
    await createConnection(db, org, conn, {
      integration: 'app-store-connect',
      name: 'App Store Connect',
      secrets: '{}',
      keyHint: 'KEY1',
      webhookToken: randomUUID().replaceAll('-', ''),
    })
    await saveStoreApps(
      db,
      org,
      conn,
      [
        { id: '111', name: 'Paid App', bundleId: 'com.example.paid', sku: 'PAID' },
        { id: '222', name: 'Other App', bundleId: 'com.example.other', sku: 'OTHER' },
      ],
      NOW,
    )
    await setStoreAppProduct(db, org, conn, ['111'], paid)
    await setStoreAppProduct(db, org, conn, ['222'], other)
  })
  afterAll(async () => {
    await deleteConnectionData(clickhouse, org, conn)
    await deleteStoreRows(clickhouse, org, conn)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
    await clickhouse.close()
  })

  it('reads every vendor number of the account and gives each sale its product', async () => {
    await addStoreVendor(db, conn, '80000001')
    await addStoreVendor(db, conn, '80000002')
    await addStoreVendor(db, conn, '80000009')
    await sales.sync()
    // A number Apple refuses says so and never blocks the others.
    expect((await listStoreVendors(db, conn)).map((v) => [v.number, v.error])).toEqual([
      ['80000001', null],
      ['80000002', null],
      ['80000009', 'Refused: no such vendor'],
    ])
    expect(await payments()).toHaveLength(3)
    await removeStoreVendor(db, conn, '80000009')
    await sales.sync()
    expect(await payments()).toEqual([
      ['paid', 'paid', 299, 0, 89],
      ['paid', 'paid', 599, 0, 179],
      ['other', 'paid', 999, 0, 299],
    ])
    const links = await listConnectionProjects(db, org)
    expect(links.map((l) => [l.projectId === paid ? 'paid' : 'other', l.rule])).toEqual(
      expect.arrayContaining([
        ['paid', { mode: 'apps', values: ['111'] }],
        ['other', { mode: 'apps', values: ['222'] }],
      ]),
    )
    expect((await listProjectAreas(db, org, paid)).get('money')).toBe('set_up')
  })

  it('asks Apple nothing until the next read is due', async () => {
    calls = 0
    await sales.sync()
    expect(calls).toBe(0)
  })

  it('leaves in-app purchases to RevenueCat once it counts the app', async () => {
    await createConnection(db, org, cat, {
      integration: 'revenuecat',
      name: 'RevenueCat',
      secrets: JSON.stringify({ key: encryptSecret('sk_test', secret) }),
      keyHint: 'test',
      webhookToken: randomUUID().replaceAll('-', ''),
    })
    await setConnectionProject(db, org, cat, paid, { mode: 'apps', values: ['app_ios'] })
    await sales.sync()
    expect((await listConnectionApps(db, conn)).map((a) => [a.id, a.iapBy]).sort()).toEqual([
      ['111', 'revenuecat'],
      ['222', 'apple'],
    ])
    expect(await payments()).toEqual([
      ['paid', 'paid', 599, 0, 179],
      ['other', 'paid', 999, 0, 299],
    ])
  })

  it('takes a report made again and a refund', async () => {
    clock = new Date(NOW.getTime() + 4 * 3_600_000)
    report['80000001 2026-12-21'] = [sale('111', 5.99, 4.2), sale('111', 6.99, 4.9)]
    report['80000001 2026-12-25'] = [sale('111', -5.99, -4.2, {}, -1)]
    await sales.sync()
    expect(await payments()).toEqual([
      ['paid', 'refunded', 599, 599, 0],
      ['paid', 'paid', 699, 0, 209],
      ['other', 'paid', 999, 0, 299],
    ])
  })

  it('moves with the app, and leaves with it', async () => {
    await setStoreAppProduct(db, org, conn, ['222'], paid)
    await sales.sync()
    expect((await payments()).map((p) => p[0])).toEqual(['paid', 'paid', 'paid'])
    const links = (await listConnectionProjects(db, org)).filter((l) => l.connectionId === conn)
    expect(links.map((l) => [l.projectId === paid, l.rule])).toEqual([
      [true, { mode: 'apps', values: ['111', '222'] }],
    ])
    expect((await listProjectAreas(db, org, other)).get('money')).toBeUndefined()
    await setStoreAppProduct(db, org, conn, ['111', '222'], null)
    await sales.sync()
    expect(await payments()).toEqual([])
  })
})
