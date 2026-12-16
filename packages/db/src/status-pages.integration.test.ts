import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openIncident } from './alerts'
import { createDb } from './client'
import { createGroup } from './groups'
import {
  checkMaintenance,
  endMaintenance,
  listMaintenance,
  saveMaintenance,
  takeEndedMaintenance,
  underMaintenance,
} from './maintenance'
import { migrateToLatest } from './migrate'
import { createMonitor, setMonitorStatus } from './monitors'
import { createProject } from './projects'
import {
  addStatusUpdate,
  createStatusIncident,
  createStatusPage,
  findPublicStatusPage,
  getStatusPage,
  listStatusIncidents,
  setStatusComponents,
  statusPageDomains,
  statusPagesForProject,
  updateStatusPage,
} from './status-pages'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000f1'
const other = '00000000-0000-4000-8000-0000000000f2'

const site = (name: string) => ({
  name,
  kind: 'site' as const,
  url: `https://${name.toLowerCase()}.example.com`,
  intervalSeconds: 60,
  graceSeconds: 0,
})

function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('missing')
  return value
}

describe.skipIf(!url)('status pages and maintenance (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('status_page').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('maintenance_window').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('incident').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('product_group').where('org_id', 'in', [org, other]).execute()
    await db.deleteFrom('project').where('org_id', 'in', [org, other]).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('shows only the chosen monitors of what the page covers, and incidents across pages', async () => {
    const kite = await createProject(db, org, { name: 'Kitebox' })
    const lumen = await createProject(db, org, { name: 'Lumen' })
    const foreign = await createProject(db, other, { name: 'Alheio' })
    const kiteSite = must(await createMonitor(db, org, kite.id, site('Kite')))
    const kiteApi = must(await createMonitor(db, org, kite.id, site('KiteApi')))
    const lumenSite = must(await createMonitor(db, org, lumen.id, site('Lumen')))
    const foreignSite = must(await createMonitor(db, other, foreign.id, site('Foreign')))
    const group = await createGroup(db, org, { name: 'All ours', projectIds: [kite.id, lumen.id] })

    // A product page starts unpublished with its monitors; a group page has every product's.
    const kitePage = await createStatusPage(db, org, {
      title: 'Kitebox status',
      scope: { projectId: kite.id },
      locale: 'en',
    })
    const groupPage = await createStatusPage(db, org, {
      title: 'Our services',
      scope: { groupId: group.id },
      locale: 'pt-BR',
    })
    expect(kitePage && groupPage).toBeTruthy()
    expect(
      await createStatusPage(db, org, {
        title: 'X',
        scope: { projectId: foreign.id },
        locale: 'en',
      }),
    ).toBeNull()
    const kiteDetail = await getStatusPage(db, org, kitePage as string)
    expect(kiteDetail?.slug).toBe('kitebox')
    expect(kiteDetail?.components.map((c) => c.monitor_id)).toEqual([kiteSite.id, kiteApi.id])
    const groupDetail = await getStatusPage(db, org, groupPage as string)
    expect(groupDetail?.components.map((c) => c.section)).toEqual(['Kitebox', 'Kitebox', 'Lumen'])
    expect(await getStatusPage(db, other, kitePage as string)).toBeNull()

    // Unpublished pages are not public.
    expect(await findPublicStatusPage(db, { slug: 'kitebox' })).toBeNull()
    expect(
      await updateStatusPage(db, org, kitePage as string, {
        title: 'Kitebox',
        intro: null,
        locale: 'en',
        slug: 'kitebox',
        domain: 'status.kitebox.example',
        published: true,
      }),
    ).toBe('ok')
    expect(
      await updateStatusPage(db, org, groupPage as string, {
        title: 'Ours',
        intro: 'Everything',
        locale: 'pt-BR',
        slug: 'kitebox',
        domain: null,
        published: true,
      }),
    ).toBe('slug')
    expect(await statusPageDomains(db)).toContain('status.kitebox.example')

    // Components: only monitors the page covers, renamed, in order.
    await setStatusComponents(db, org, kitePage as string, [
      { monitorId: kiteApi.id, name: ' API ', section: 'Core' },
      { monitorId: lumenSite.id, name: 'Not mine', section: '' },
      { monitorId: foreignSite.id, name: 'Foreign', section: '' },
    ])
    const pub = await findPublicStatusPage(db, { domain: 'status.kitebox.example' })
    expect(pub?.components.map((c) => [c.monitor_id, c.name, c.section])).toEqual([
      [kiteApi.id, 'API', 'Core'],
    ])

    // An incident written on the group page shows on the product page through its monitor.
    const incident = await createStatusIncident(
      db,
      org,
      groupPage as string,
      {
        title: 'Slow API',
        impact: 'minor',
        state: 'investigating',
        body: 'Looking into it.',
        monitorIds: [kiteApi.id, foreignSite.id],
      },
      null,
      new Date('2026-12-10T10:00:00Z'),
    )
    expect(incident).toBeTruthy()
    const since = new Date('2026-09-01T00:00:00Z')
    const onKite = await listStatusIncidents(
      db,
      org,
      { id: kitePage as string, monitorIds: [kiteApi.id] },
      since,
    )
    expect(onKite.map((i) => i.title)).toEqual(['Slow API'])
    expect(onKite[0]?.monitorIds).toEqual([kiteApi.id])
    expect(
      await listStatusIncidents(
        db,
        org,
        { id: kitePage as string, monitorIds: [kiteSite.id] },
        since,
      ),
    ).toEqual([])

    await addStatusUpdate(
      db,
      org,
      incident as string,
      { state: 'resolved', body: 'Fixed.' },
      null,
      new Date('2026-12-10T11:00:00Z'),
    )
    const [resolved] = await listStatusIncidents(
      db,
      org,
      { id: groupPage as string, monitorIds: [] },
      since,
    )
    expect(resolved?.state).toBe('resolved')
    expect(resolved?.updates.map((u) => u.body)).toEqual(['Fixed.', 'Looking into it.'])
    // Resolved before `since`: gone from the page.
    expect(
      await listStatusIncidents(
        db,
        org,
        { id: groupPage as string, monitorIds: [] },
        new Date('2026-12-11T00:00:00Z'),
      ),
    ).toEqual([])
    expect(
      await addStatusUpdate(
        db,
        other,
        incident as string,
        { state: 'monitoring', body: 'x' },
        null,
      ),
    ).toBe(false)

    expect((await statusPagesForProject(db, org, lumen.id)).map((p) => p.title)).toEqual([
      'Our services',
    ])
  })

  it('holds emergencies during a window and opens the ones still down when it ends', async () => {
    const shop = await createProject(db, org, { name: 'Shopwise' })
    const front = must(await createMonitor(db, org, shop.id, site('Front')))
    const back = must(await createMonitor(db, org, shop.id, site('Back')))
    const start = new Date('2026-12-16T02:00:00Z')
    const end = new Date('2026-12-16T04:00:00Z')
    const during = new Date('2026-12-16T03:00:00Z')

    expect(
      checkMaintenance({ title: 'x', body: null, startsAt: end, endsAt: start, targets: [] }),
    ).toBe('order')
    // Only the front monitor is covered.
    const id = await saveMaintenance(
      db,
      org,
      {
        title: 'Database upgrade',
        body: 'We move the database.',
        startsAt: start,
        endsAt: end,
        targets: [{ projectId: shop.id, monitorId: front.id }],
      },
      null,
    )
    expect(id).toBeTruthy()
    expect(
      await saveMaintenance(
        db,
        other,
        {
          title: 'x',
          body: null,
          startsAt: start,
          endsAt: end,
          targets: [{ projectId: shop.id, monitorId: null }],
        },
        null,
      ),
    ).toBeNull()

    expect(await underMaintenance(db, org, shop.id, front.id, during)).toBe(true)
    expect(await underMaintenance(db, org, shop.id, back.id, during)).toBe(false)
    // A product emergency with no monitor needs the whole product covered.
    expect(await underMaintenance(db, org, shop.id, null, during)).toBe(false)
    expect(await underMaintenance(db, org, shop.id, front.id, end)).toBe(false)

    const down = (monitorId: string) =>
      openIncident(db, {
        orgId: org,
        projectId: shop.id,
        monitorId,
        kind: 'monitor_down',
        dedupeKey: `monitor:${monitorId}:down`,
        data: {},
        at: during,
      })
    expect(await down(front.id)).toBeNull()
    expect(await down(back.id)).not.toBeNull()

    // The whole product: every emergency of it waits, signals still open.
    await saveMaintenance(
      db,
      org,
      {
        title: 'Database upgrade',
        body: null,
        startsAt: start,
        endsAt: end,
        targets: [
          { projectId: shop.id, monitorId: null },
          { projectId: shop.id, monitorId: front.id },
        ],
      },
      null,
      id as string,
    )
    const [window] = await listMaintenance(db, org)
    expect(window?.targets).toEqual([
      { projectId: shop.id, projectName: 'Shopwise', monitorId: null, monitorName: null },
    ])
    expect(
      await openIncident(db, {
        orgId: org,
        projectId: shop.id,
        kind: 'error_spike',
        dedupeKey: `errors:${shop.id}:spike`,
        data: {},
        at: during,
      }),
    ).toBeNull()
    expect(
      await openIncident(db, {
        orgId: org,
        projectId: shop.id,
        kind: 'signups_dropped',
        dedupeKey: `usage:${shop.id}:signups`,
        data: {},
        at: during,
      }),
    ).not.toBeNull()

    // At the end, a monitor still down is handed back once.
    await setMonitorStatus(db, front.id, 'unknown', 'down', during)
    expect(await takeEndedMaintenance(db, new Date('2026-12-16T03:59:00Z'))).toEqual([])
    const ended = await takeEndedMaintenance(db, new Date('2026-12-16T04:01:00Z'))
    expect(ended.map((m) => m.id)).toEqual([front.id])
    expect(await takeEndedMaintenance(db, new Date('2026-12-16T04:02:00Z'))).toEqual([])

    // Ending now: a window that started ends; one that has not started is removed.
    const later = await saveMaintenance(
      db,
      org,
      {
        title: 'Later',
        body: null,
        startsAt: new Date('2026-12-20T00:00:00Z'),
        endsAt: new Date('2026-12-20T01:00:00Z'),
        targets: [{ projectId: shop.id, monitorId: null }],
      },
      null,
    )
    expect(await endMaintenance(db, org, later as string, during)).toBe('removed')
    expect((await listMaintenance(db, org, { since: during })).map((w) => w.title)).toEqual([
      'Database upgrade',
    ])
  })

  // takeEndedMaintenance looks at every organization, so this lives in the
  // same file (run in order) as the other test that calls it.
  it('repeat a window, keep each past one, and skip one ahead', async () => {
    const app = await createProject(db, org, { name: 'Nightly' })
    const first = {
      startsAt: new Date('2026-12-01T05:00:00Z'),
      endsAt: new Date('2026-12-01T06:00:00Z'),
    }
    const id = must(
      await saveMaintenance(
        db,
        org,
        {
          title: 'Backup',
          body: null,
          ...first,
          targets: [{ projectId: app.id, monitorId: null }],
          repeat: 'daily',
          repeatUntil: null,
          timeZone: 'UTC',
        },
        null,
      ),
    )
    await takeEndedMaintenance(db, new Date('2026-12-01T06:01:00Z'))
    const windows = await listMaintenance(db, org, { projectIds: [app.id] })
    const series = windows.find((w) => w.id === id)
    const past = windows.find((w) => w.seriesId === id)
    expect(series?.startsAt.toISOString()).toBe('2026-12-02T05:00:00.000Z')
    expect(series?.repeat).toBe('daily')
    expect(past?.startsAt.toISOString()).toBe('2026-12-01T05:00:00.000Z')
    expect(past?.repeat).toBeNull()
    expect(past?.targets).toHaveLength(1)

    // Skipping the next one moves the series a day on.
    expect(await endMaintenance(db, org, id, new Date('2026-12-01T12:00:00Z'))).toBe('skipped')
    const moved = (await listMaintenance(db, org, { projectIds: [app.id] })).find(
      (w) => w.id === id,
    )
    expect(moved?.startsAt.toISOString()).toBe('2026-12-03T05:00:00.000Z')
  })
})
