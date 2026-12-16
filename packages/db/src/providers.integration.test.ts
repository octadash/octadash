import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  ACTION_COOLDOWN_MS,
  actionToRun,
  deleteAction,
  finishActionRun,
  listActionRuns,
  listActions,
  saveAction,
  startActionRun,
} from './emergency-actions'
import { migrateToLatest } from './migrate'
import { createMonitor } from './monitors'
import { createProject } from './projects'
import {
  monitorUsers,
  providerOutages,
  providersDownNow,
  providersUsedBy,
  setMonitorUsers,
} from './providers'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000f4001'
const otherOrg = '00000000-0000-4000-8000-0000000f4002'
const incident = '00000000-0000-4000-8000-0000000f4003'
const SECRET = 'a'.repeat(32)
const T0 = new Date('2026-12-10T10:00:00Z')
const min = (n: number) => new Date(T0.getTime() + n * 60_000)

describe.skipIf(!url)('providers and safe actions (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  let blog = ''
  let api = ''
  let stranger = ''
  let openai = ''
  const clean = async () => {
    for (const id of [org, otherOrg]) {
      await db.deleteFrom('action_run').where('org_id', '=', id).execute()
      await db.deleteFrom('incident_event').where('org_id', '=', id).execute()
      await db.deleteFrom('incident').where('org_id', '=', id).execute()
      await db.deleteFrom('monitor_outage').where('org_id', '=', id).execute()
      await db.deleteFrom('project').where('org_id', '=', id).execute()
    }
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
    shop = (await createProject(db, org, { name: 'Providers Shop' })).id
    blog = (await createProject(db, org, { name: 'Providers Blog' })).id
    api = (await createProject(db, org, { name: 'Providers API' })).id
    stranger = (await createProject(db, otherOrg, { name: 'Elsewhere' })).id
    const monitor = await createMonitor(db, org, shop, {
      name: 'OpenAI',
      kind: 'status',
      url: 'https://status.openai.com/api/v2/summary.json',
      intervalSeconds: 300,
      graceSeconds: 0,
    })
    openai = monitor?.id ?? ''
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('links other products of the same organization, never the owner or a stranger', async () => {
    expect(await setMonitorUsers(db, org, openai, [blog, shop, stranger, blog])).toEqual([blog])
    expect((await monitorUsers(db, org, [openai])).get(openai)).toEqual([blog])
    expect((await providersUsedBy(db, org, blog)).map((row) => row.name)).toEqual(['OpenAI'])
    expect(await providersUsedBy(db, org, api)).toEqual([])
    expect(await setMonitorUsers(db, org, openai, [blog, api])).toHaveLength(2)
    expect(await setMonitorUsers(db, org, openai, [])).toEqual([])
    expect((await monitorUsers(db, org, [openai])).get(openai)).toBeUndefined()
  })

  it('a site monitor takes no users', async () => {
    const site = await createMonitor(db, org, shop, {
      name: 'Site',
      kind: 'site',
      url: 'https://shop.example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    expect(await setMonitorUsers(db, org, site?.id ?? '', [blog])).toEqual([])
  })

  it('finds the provider outages around an emergency, for the owner and each user', async () => {
    await setMonitorUsers(db, org, openai, [blog])
    await db
      .insertInto('monitor_outage')
      .values([
        {
          org_id: org,
          project_id: shop,
          monitor_id: openai,
          started_at: min(0),
          ended_at: min(30),
        },
        {
          org_id: org,
          project_id: shop,
          monitor_id: openai,
          started_at: min(-600),
          ended_at: min(-590),
        },
      ])
      .execute()
    const around = await providerOutages(db, org, [blog, shop, api], min(20), min(60))
    expect(
      around
        .map((o) => [o.projectId === blog ? 'blog' : o.projectId === shop ? 'shop' : 'api', o.name])
        .sort(),
    ).toEqual([
      ['blog', 'OpenAI'],
      ['shop', 'OpenAI'],
    ])
    expect(await providerOutages(db, org, [api], min(20), min(60))).toEqual([])
    expect(await providerOutages(db, org, [blog], min(40), min(60))).toEqual([])
  })

  it('says which providers are down now, for each product', async () => {
    expect((await providersDownNow(db, [blog])).size).toBe(0)
    await db.updateTable('monitor').set({ status: 'down' }).where('id', '=', openai).execute()
    const down = await providersDownNow(db, [blog, shop, api])
    expect(down.get(blog)).toEqual(['OpenAI'])
    expect(down.get(shop)).toEqual(['OpenAI'])
    expect(down.get(api)).toBeUndefined()
    await db.updateTable('monitor').set({ paused: true }).where('id', '=', openai).execute()
    expect((await providersDownNow(db, [blog])).size).toBe(0)
  })

  it('keeps the secret header encrypted, never listed, and kept on a change without it', async () => {
    const id = await saveAction(
      db,
      org,
      shop,
      {
        name: ' Restart the API ',
        note: 'When the API answers 502.',
        method: 'POST',
        url: 'https://deploy.example.com/api/v1/applications/abc/restart',
        headerName: 'Authorization',
        headerValue: 'Bearer secret-token',
        body: null,
      },
      { secret: SECRET, userId: '00000000-0000-4000-8000-0000000f40aa' },
    )
    expect(id).toBeTruthy()
    const stored = await db
      .selectFrom('emergency_action')
      .selectAll()
      .where('id', '=', id ?? '')
      .executeTakeFirstOrThrow()
    expect(stored.header_value).not.toContain('secret-token')
    const [listed] = await listActions(db, org, [shop])
    expect(listed).toMatchObject({ name: 'Restart the API', has_secret: true })
    expect(Object.keys(listed ?? {})).not.toContain('header_value')
    await saveAction(
      db,
      org,
      shop,
      {
        id: id ?? '',
        name: 'Restart the API',
        note: '',
        method: 'POST',
        url: stored.url,
        headerName: 'Authorization',
        body: null,
      },
      { secret: SECRET, userId: '00000000-0000-4000-8000-0000000f40aa' },
    )
    expect((await actionToRun(db, org, id ?? '', SECRET))?.header_value).toBe('Bearer secret-token')
    expect(await actionToRun(db, otherOrg, id ?? '', SECRET)).toBeNull()
    expect(
      await saveAction(
        db,
        otherOrg,
        shop,
        {
          name: 'x',
          note: '',
          method: 'GET',
          url: 'https://x.example.com',
          headerName: null,
          body: null,
        },
        { secret: SECRET, userId: null },
      ),
    ).toBeNull()
  })

  it('runs an action once per emergency within the cooldown and writes it in the timeline', async () => {
    const [action] = await listActions(db, org, [shop])
    const base = {
      orgId: org,
      actionId: action?.id ?? '',
      actionName: 'Restart the API',
      incidentId: incident,
      userId: '00000000-0000-4000-8000-0000000f40aa',
      via: 'panel' as const,
    }
    await db
      .insertInto('incident')
      .values({
        id: incident,
        org_id: org,
        project_id: shop,
        monitor_id: null,
        parent_id: null,
        kind: 'monitor_down',
        level: 'emergency',
        dedupe_key: `test:${incident}`,
        data: JSON.stringify({ name: 'API' }),
        channel_ids: null,
        started_at: T0,
        notify_after: T0,
        resolved_at: null,
        acknowledged_at: null,
        acknowledged_by: null,
        notified_open_at: null,
        notified_resolve_at: null,
      })
      .execute()
    const [a, b] = await Promise.all([
      startActionRun(db, { ...base, at: min(1) }),
      startActionRun(db, { ...base, at: min(1) }),
    ])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    await finishActionRun(
      db,
      (a ?? b) as string,
      { ok: true, status: 200, detail: '{"message":"Restart queued."}' },
      min(1),
    )
    expect(
      await startActionRun(db, {
        ...base,
        at: new Date(min(1).getTime() + ACTION_COOLDOWN_MS - 1000),
      }),
    ).toBeNull()
    expect(
      await startActionRun(db, {
        ...base,
        at: new Date(min(1).getTime() + ACTION_COOLDOWN_MS + 1000),
      }),
    ).toBeTruthy()
    const runs = await listActionRuns(db, org, incident)
    expect(runs).toHaveLength(2)
    expect(runs[1]).toMatchObject({ ok: true, status: 200, action_name: 'Restart the API' })
    const events = await db
      .selectFrom('incident_event')
      .selectAll()
      .where('incident_id', '=', incident)
      .execute()
    expect(events.map((e) => e.kind)).toEqual(['action'])
    expect(JSON.parse(events[0]?.body ?? '{}')).toEqual({
      name: 'Restart the API',
      ok: true,
      status: 200,
    })
    // Deleting the action keeps its runs, by name.
    expect(await deleteAction(db, org, action?.id ?? '')).toMatchObject({ name: 'Restart the API' })
    expect((await listActionRuns(db, org, incident))[0]).toMatchObject({
      action_id: null,
      action_name: 'Restart the API',
    })
  })
})
