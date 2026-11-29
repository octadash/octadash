import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  addInfraEvents,
  type InfraResourceInput,
  knownDeploys,
  listConnectionResources,
  listProductInfra,
  markInfraGone,
  restartsSince,
  saveInfraResources,
  setInfraProduct,
} from './infra'
import { migrateToLatest } from './migrate'
import { createConnection } from './money'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005b2'

const at = new Date('2026-03-02T12:00:00Z')

const resource = (over: Partial<InfraResourceInput> = {}): InfraResourceInput => ({
  id: 'app-1',
  kind: 'app',
  name: 'web',
  group: 'Shop / production',
  status: 'running:healthy',
  state: 'running',
  health: 'healthy',
  stateSince: at,
  restarts: 0,
  lastRestartAt: null,
  lastRestartReason: null,
  gaveUp: false,
  url: 'https://shop.example.com',
  link: null,
  deploying: null,
  seenAt: at,
  ...over,
})

describe.skipIf(!url)('platform resources (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  const conn = randomUUID()

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Infra Shop' })).id
    await createConnection(db, org, conn, {
      integration: 'coolify',
      name: 'Coolify',
      secrets: '{}',
      keyHint: 'ab12',
      webhookToken: randomUUID().replaceAll('-', ''),
    })
  })
  afterAll(async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('keeps resources, their product, restarts and the last deploy', async () => {
    await saveInfraResources(db, org, conn, [
      resource(),
      resource({ id: 'db-1', kind: 'database', name: 'pg' }),
    ])
    await addInfraEvents(db, org, conn, [
      { resourceId: 'app-1', projectId: null, kind: 'restart', at, data: { count: 2 } },
      {
        resourceId: 'app-1',
        projectId: null,
        kind: 'deploy',
        key: 'dep-1',
        at,
        data: { status: 'running', commit: 'abc1234' },
      },
    ])
    // The same deploy again only moves its status.
    await addInfraEvents(db, org, conn, [
      {
        resourceId: 'app-1',
        projectId: null,
        kind: 'deploy',
        key: 'dep-1',
        at,
        data: { status: 'finished', commit: 'abc1234' },
      },
    ])
    expect(await knownDeploys(db, conn, ['dep-1', 'dep-2'])).toEqual(
      new Map([['dep-1', 'finished']]),
    )
    expect(await restartsSince(db, conn, 'app-1', new Date(at.getTime() - 60_000))).toBe(2)

    // Nothing shows on a product until someone says whose it is.
    expect(await listProductInfra(db, org, [shop], at)).toEqual([])
    expect(await setInfraProduct(db, org, conn, ['app-1'], shop)).toBe(1)
    // A new read never takes the product away.
    await saveInfraResources(db, org, conn, [resource({ status: 'exited', state: 'stopped' })])
    const rows = await listProductInfra(db, org, [shop], at)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'app-1',
      state: 'stopped',
      connectionName: 'Coolify',
      restartsDay: 2,
      lastDeploy: { id: 'dep-1', status: 'finished', commit: 'abc1234' },
    })

    await markInfraGone(db, conn, ['app-1'], at)
    expect(await listProductInfra(db, org, [shop], at)).toEqual([])
    const all = await listConnectionResources(db, conn)
    expect(all.find((r) => r.id === 'app-1')?.goneAt).toEqual(at)
    expect(all.find((r) => r.id === 'app-1')?.projectId).toBe(shop)
  })
})
