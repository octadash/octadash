import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  getDeploy,
  listConnectionDeploys,
  listDeploys,
  listDeployTargets,
  noteDeployTarget,
  saveDeploy,
  setDeployTargetProduct,
} from './deploys'
import { addInfraEvents, saveInfraResources } from './infra'
import { migrateToLatest } from './migrate'
import { createConnection } from './money'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005d1'
const at = new Date('2026-03-02T12:00:00Z')
const min = 60_000

describe.skipIf(!url)('deploys (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  const github = randomUUID()
  const coolify = randomUUID()
  const window = { from: new Date(at.getTime() - 60 * min), to: new Date(at.getTime() + 60 * min) }

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Deploy Shop' })).id
    for (const [id, integration] of [
      [github, 'github'],
      [coolify, 'coolify'],
    ] as const) {
      await createConnection(db, org, id, {
        integration,
        name: integration,
        secrets: '{}',
        keyHint: 'ab12',
        webhookToken: randomUUID().replaceAll('-', ''),
      })
    }
  })

  afterAll(async () => {
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  const github1 = (over: Partial<Parameters<typeof saveDeploy>[1]> = {}) => ({
    orgId: org,
    projectId: null,
    connectionId: github,
    source: 'github' as const,
    target: 'acme/shop',
    key: 'acme/shop#deployment:1',
    environment: 'production',
    status: 'running' as const,
    commit: 'abc1234def',
    message: 'Fix checkout',
    startedAt: at,
    finishedAt: null,
    data: {},
    ...over,
  })

  it('keeps a deploy without a product and shows it once the repository gets one', async () => {
    expect(
      await noteDeployTarget(db, {
        orgId: org,
        connectionId: github,
        target: 'acme/shop',
        name: 'acme/shop',
        link: 'https://github.com/acme/shop',
      }),
    ).toBeNull()
    await saveDeploy(db, github1())
    expect(await listDeploys(db, { orgId: org, projectIds: null, ...window })).toHaveLength(0)
    expect(await listConnectionDeploys(db, github)).toHaveLength(1)

    expect(await setDeployTargetProduct(db, org, github, 'acme/shop', shop)).toBe(true)
    const [deploy] = await listDeploys(db, { orgId: org, projectIds: [shop], ...window })
    expect(deploy).toMatchObject({ projectId: shop, name: 'acme/shop', status: 'running' })
    expect((await listDeployTargets(db, github))[0]).toMatchObject({ projectId: shop, deploys: 1 })
    expect(await setDeployTargetProduct(db, org, github, 'acme/other', shop)).toBe(false)
  })

  it('moves the same deploy as later webhooks arrive, and an ended one stays ended', async () => {
    await saveDeploy(
      db,
      github1({
        projectId: shop,
        status: 'finished',
        finishedAt: new Date(at.getTime() + 2 * min),
      }),
    )
    await saveDeploy(db, github1({ projectId: shop, status: 'running' }))
    const rows = await listDeploys(db, { orgId: org, projectIds: [shop], ...window })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe('finished')
    expect(rows[0]?.finishedAt?.toISOString()).toBe(new Date(at.getTime() + 2 * min).toISOString())
    const found = await getDeploy(db, org, rows[0]?.id ?? '')
    expect(found?.id).toBe(rows[0]?.id)
  })

  it('reads Coolify deploys with the others, but not a restart that built nothing', async () => {
    await saveInfraResources(db, org, coolify, [
      {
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
        url: null,
        link: null,
        deploying: null,
        seenAt: at,
      },
    ])
    await addInfraEvents(db, org, coolify, [
      {
        resourceId: 'app-1',
        projectId: shop,
        kind: 'deploy',
        key: 'd-1',
        at: new Date(at.getTime() + 10 * min),
        data: {
          status: 'finished',
          commit: 'fff0000',
          finishedAt: new Date(at.getTime() + 12 * min).toISOString(),
        },
      },
      {
        resourceId: 'app-1',
        projectId: shop,
        kind: 'deploy',
        key: 'd-2',
        at: new Date(at.getTime() + 20 * min),
        data: { status: 'finished', restartOnly: true },
      },
    ])
    const rows = await listDeploys(db, { orgId: org, projectIds: [shop], ...window })
    expect(rows.map((r) => r.source)).toEqual(['coolify', 'github'])
    expect(rows[0]).toMatchObject({
      name: 'web',
      environment: 'Shop / production',
      commit: 'fff0000',
    })
    expect(
      await listDeploys(db, {
        orgId: org,
        projectIds: [shop],
        ...window,
        statuses: ['failed'],
      }),
    ).toHaveLength(0)
  })
})
