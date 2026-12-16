import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { saveMaintenance } from './maintenance'
import { migrateToLatest } from './migrate'
import { createMonitor, setMonitorStatus, updateMonitor } from './monitors'
import { createProject } from './projects'
import { serviceLevels, setMonitorSlo, setProductSlo, syncOutages } from './sla'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005a1'
const H = 3_600_000

describe.skipIf(!url)('service levels (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await db.deleteFrom('maintenance_window').where('org_id', '=', org).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('maintenance_window').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('logs outages with the state and measures them against targets', async () => {
    const project = await createProject(db, org, { name: 'Levels' })
    const site = await createMonitor(db, org, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    const api = await createMonitor(db, org, project.id, {
      name: 'API',
      kind: 'health',
      url: 'https://example.com/health',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    if (!site || !api) throw new Error('no monitor')
    const start = new Date(Date.now() - 10 * H)
    await sql`update monitor set created_at = ${start} where id in (${site.id}, ${api.id})`.execute(
      db,
    )

    const at = (h: number) => new Date(start.getTime() + h * H)
    expect(await setMonitorStatus(db, site.id, 'unknown', 'down', at(1))).toBe(true)
    expect(await setMonitorStatus(db, site.id, 'down', 'up', at(2))).toBe(true)
    // A lost race writes nothing.
    expect(await setMonitorStatus(db, site.id, 'down', 'up', at(3))).toBe(false)
    await setMonitorStatus(db, api.id, 'unknown', 'down', at(4))
    await setMonitorStatus(db, api.id, 'down', 'up', at(6))
    await saveMaintenance(
      db,
      org,
      {
        title: 'Database upgrade',
        body: null,
        startsAt: at(5),
        endsAt: at(6),
        targets: [{ projectId: project.id, monitorId: api.id }],
      },
      null,
    )

    expect(await setProductSlo(db, org, project.id, 99.5)).toBe(true)
    expect(await setMonitorSlo(db, org, api.id, 80)).toBe(true)
    expect(await setMonitorSlo(db, 'ffffffff-0000-4000-8000-000000000000', api.id, 80)).toBe(false)

    const [product] = await serviceLevels(db, org, {
      from: start,
      to: at(10),
      projectIds: [project.id],
      now: at(10),
    })
    expect(product?.level.downMs).toBe(2 * H)
    expect(product?.level.availability).toBe(80)
    expect(product?.met).toBe(false)
    const byName = new Map(product?.monitors.map((m) => [m.name, m]))
    expect(byName.get('Site')).toMatchObject({ target: 99.5, ownTarget: null, met: false })
    expect(byName.get('Site')?.level.downMs).toBe(H)
    expect(byName.get('API')).toMatchObject({ target: 80, met: true })
    expect(byName.get('API')?.level.countedMs).toBe(9 * H)
  })

  it('ends the outage of a paused monitor and opens one when it is watched again, still down', async () => {
    const project = await createProject(db, org, { name: 'Paused' })
    const m = await createMonitor(db, org, project.id, {
      name: 'Site',
      kind: 'site',
      url: 'https://example.org',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    if (!m) throw new Error('no monitor')
    await setMonitorStatus(db, m.id, 'unknown', 'down', new Date(Date.now() - H))
    const input = { name: 'Site', url: 'https://example.org', intervalSeconds: 60, graceSeconds: 0 }
    await updateMonitor(db, org, m.id, { ...input, paused: true })
    await syncOutages(db, new Date())
    const open = () =>
      db
        .selectFrom('monitor_outage')
        .select('id')
        .where('monitor_id', '=', m.id)
        .where('ended_at', 'is', null)
        .execute()
    expect(await open()).toHaveLength(0)
    await updateMonitor(db, org, m.id, { ...input, paused: false })
    await syncOutages(db, new Date())
    expect(await open()).toHaveLength(1)
  })
})
