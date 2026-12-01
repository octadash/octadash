import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createConnection } from './money'
import { createProject } from './projects'
import {
  importedInstances,
  listConnectionApps,
  listProductApps,
  markStoreImported,
  markStoreRequests,
  recordStoreImport,
  saveStoreApps,
  saveStoreDayHashes,
  setStoreAppProduct,
  storeDayHashes,
} from './stores'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000007b1'
const at = new Date('2026-11-30T12:00:00Z')

describe.skipIf(!url)('store apps (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''
  const conn = randomUUID()

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Store Notes' })).id
    await createConnection(db, org, conn, {
      integration: 'app-store-connect',
      name: 'App Store Connect',
      secrets: '{}',
      keyHint: 'KEY1',
      webhookToken: randomUUID().replaceAll('-', ''),
    })
  })
  afterAll(async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('keeps the apps, their product and how far their data goes', async () => {
    await saveStoreApps(
      db,
      org,
      conn,
      [
        { id: '1', name: 'Notes', bundleId: 'com.example.notes', sku: 'NOTES' },
        { id: '2', name: 'Old', bundleId: 'com.example.old', sku: 'OLD' },
      ],
      at,
    )
    expect(await setStoreAppProduct(db, org, conn, ['1'], product)).toBe(1)
    // The next read no longer lists app 2, and renames app 1: the product stays.
    await saveStoreApps(
      db,
      org,
      conn,
      [{ id: '1', name: 'Notes Pro', bundleId: 'com.example.notes', sku: 'NOTES' }],
      at,
    )
    await markStoreRequests(db, conn, '1', {
      ongoing: 'r-on',
      snapshot: 'r-snap',
      requestedAt: at,
      error: null,
    })
    await markStoreImported(db, conn, '1', '2026-11-29', at)
    await markStoreImported(db, conn, '1', '2026-11-20', at)
    const apps = await listConnectionApps(db, conn)
    expect(apps.map((a) => [a.id, a.name, a.projectId, a.goneAt !== null])).toEqual([
      ['1', 'Notes Pro', product, false],
      ['2', 'Old', null, true],
    ])
    const [mine] = await listProductApps(db, org, [product])
    expect(mine).toMatchObject({
      ongoingRequest: 'r-on',
      snapshotRequest: 'r-snap',
      dataThrough: '2026-11-29',
    })

    await recordStoreImport(db, {
      connectionId: conn,
      appId: '1',
      instanceId: 'i1',
      report: 'App Crashes',
      processingDate: '2026-11-30',
      rows: 3,
    })
    await recordStoreImport(db, {
      connectionId: conn,
      appId: '1',
      instanceId: 'i1',
      report: 'App Crashes',
      processingDate: '2026-11-30',
      rows: 4,
    })
    expect([...(await importedInstances(db, conn, '1'))]).toEqual(['i1'])
  })
  it('remembers the hash of each day kept, per report', async () => {
    await saveStoreDayHashes(
      db,
      conn,
      'com.example.notes',
      'installs_overview',
      new Map([
        ['2026-11-29', 'a'],
        ['2026-11-30', 'b'],
      ]),
    )
    await saveStoreDayHashes(
      db,
      conn,
      'com.example.notes',
      'installs_overview',
      new Map([['2026-11-30', 'c']]),
    )
    const hashes = await storeDayHashes(db, conn, 'com.example.notes', 'installs_overview')
    expect([...hashes].sort()).toEqual([
      ['2026-11-29', 'a'],
      ['2026-11-30', 'c'],
    ])
    expect((await storeDayHashes(db, conn, 'com.example.notes', 'crashes_overview')).size).toBe(0)
  })
})
