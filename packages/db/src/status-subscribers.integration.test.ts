import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  endMaintenance,
  listMaintenance,
  nextOccurrence,
  saveMaintenance,
  takeEndedMaintenance,
} from './maintenance'
import { migrateToLatest } from './migrate'
import { createMonitor } from './monitors'
import { createProject } from './projects'
import {
  addStatusUpdate,
  createStatusIncident,
  createStatusPage,
  setStatusComponents,
  updateStatusPage,
} from './status-pages'
import {
  confirmStatusSubscription,
  countStatusSubscribers,
  expandStatusNotifications,
  listStatusSubscribers,
  recordStatusDelivery,
  setStatusEmailChannel,
  statusSubscription,
  subscribeStatus,
  takeStatusDeliveries,
  unsubscribeStatus,
} from './status-subscribers'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000e1'
const channelId = '00000000-0000-4000-8000-0000000000e9'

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

describe('repeating windows', () => {
  it('keep the wall-clock time across a clock change', () => {
    const next = nextOccurrence(
      {
        startsAt: new Date('2027-03-21T09:00:00Z'), // 10:00 in Berlin, winter time
        endsAt: new Date('2027-03-21T10:00:00Z'),
        repeat: 'weekly',
        repeatUntil: null,
        timeZone: 'Europe/Berlin',
      },
      new Date('2027-03-21T10:00:00Z'),
    )
    // 10:00 in Berlin again, now summer time.
    expect(next?.startsAt.toISOString()).toBe('2027-03-28T08:00:00.000Z')
    expect(next?.endsAt.toISOString()).toBe('2027-03-28T09:00:00.000Z')
  })

  it('skip occurrences that already ended and stop at the last day', () => {
    const daily = {
      startsAt: new Date('2027-01-01T05:00:00Z'),
      endsAt: new Date('2027-01-01T06:00:00Z'),
      repeat: 'daily' as const,
      repeatUntil: new Date('2027-01-10T23:59:00Z'),
      timeZone: 'UTC',
    }
    expect(nextOccurrence(daily, new Date('2027-01-05T05:30:00Z'))?.startsAt.toISOString()).toBe(
      '2027-01-05T05:00:00.000Z',
    )
    expect(nextOccurrence(daily, new Date('2027-01-05T06:30:00Z'))?.startsAt.toISOString()).toBe(
      '2027-01-06T05:00:00.000Z',
    )
    expect(nextOccurrence(daily, new Date('2027-01-10T07:00:00Z'))).toBeNull()
  })
})

describe.skipIf(!url)('status page subscribers (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('status_page').where('org_id', '=', org).execute()
    await db.deleteFrom('maintenance_window').where('org_id', '=', org).execute()
    await db.deleteFrom('status_notification').where('org_id', '=', org).execute()
    await db.deleteFrom('channel').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
    await db
      .insertInto('channel')
      .values({
        id: channelId,
        org_id: org,
        integration: 'smtp',
        name: 'Mail',
        config: JSON.stringify({
          host: 'smtp.example.com',
          from: 'a@example.com',
          to: 'a@example.com',
        }),
        secrets: JSON.stringify({}),
      })
      .execute()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('reach confirmed addresses that follow a system the news touches', async () => {
    const shop = await createProject(db, org, { name: 'Shopwise' })
    const front = must(await createMonitor(db, org, shop.id, site('Front')))
    const pay = must(await createMonitor(db, org, shop.id, site('Pay')))
    const pageId = must(
      await createStatusPage(db, org, {
        title: 'Shopwise status',
        scope: { projectId: shop.id },
        locale: 'en',
      }),
    )
    await setStatusComponents(db, org, pageId, [
      { monitorId: front.id, name: 'Website', section: '' },
      { monitorId: pay.id, name: 'Payments', section: '' },
    ])

    const all = await subscribeStatus(db, pageId, ' Ana@Example.com ', null)
    const some = await subscribeStatus(db, pageId, 'bo@example.com', [front.id])
    const waiting = await subscribeStatus(db, pageId, 'cy@example.com', null)
    expect(all.state).toBe('pending')
    if (all.state !== 'pending' || some.state !== 'pending' || waiting.state !== 'pending')
      throw new Error('pending expected')
    // The same address again keeps its token.
    expect(await subscribeStatus(db, pageId, 'ana@example.com', null)).toEqual(all)
    await confirmStatusSubscription(db, all.token)
    await confirmStatusSubscription(db, some.token)
    // Confirmed: the form changes nothing any more.
    expect(await subscribeStatus(db, pageId, 'ana@example.com', [pay.id])).toEqual({
      state: 'confirmed',
    })
    expect((await statusSubscription(db, all.token))?.email).toBe('ana@example.com')
    expect((await countStatusSubscribers(db, [pageId])).get(pageId)).toEqual({
      confirmed: 2,
      pending: 1,
    })

    // A draft without a channel sends nothing.
    const incident = must(
      await createStatusIncident(
        db,
        org,
        pageId,
        {
          title: 'Payments fail',
          impact: 'major',
          state: 'investigating',
          body: 'Looking.',
          monitorIds: [pay.id],
        },
        null,
      ),
    )
    expect((await expandStatusNotifications(db)).deliveries).toBe(0)

    await updateStatusPage(db, org, pageId, {
      title: 'Shopwise status',
      intro: null,
      locale: 'en',
      slug: 'shopwise-subs',
      domain: null,
      published: true,
    })
    expect(await setStatusEmailChannel(db, org, pageId, channelId)).toBe(true)
    await addStatusUpdate(
      db,
      org,
      incident,
      { state: 'identified', body: 'The card provider.' },
      null,
    )
    // Other test files run at the same time: count deliveries, not notifications.
    // Payments: only the address that follows everything (bo follows the website).
    expect((await expandStatusNotifications(db)).deliveries).toBe(1)
    const [delivery, ...rest] = await takeStatusDeliveries(db)
    expect(rest).toEqual([])
    expect(delivery?.email).toBe('ana@example.com')
    expect(delivery?.incident).toMatchObject({
      title: 'Payments fail',
      state: 'identified',
      body: 'The card provider.',
      systems: ['Payments'],
    })
    await recordStatusDelivery(db, must(delivery), null)
    expect(await takeStatusDeliveries(db)).toEqual([])

    // A new window over the whole product reaches both confirmed addresses.
    await saveMaintenance(
      db,
      org,
      {
        title: 'Upgrade',
        body: null,
        startsAt: new Date(Date.now() + 86_400_000),
        endsAt: new Date(Date.now() + 90_000_000),
        targets: [{ projectId: shop.id, monitorId: null }],
      },
      null,
    )
    expect((await expandStatusNotifications(db)).deliveries).toBe(2)
    const mails = await takeStatusDeliveries(db)
    expect(mails.map((m) => m.email).sort()).toEqual(['ana@example.com', 'bo@example.com'])
    expect(mails[0]?.maintenance?.title).toBe('Upgrade')

    expect(await unsubscribeStatus(db, all.token)).toBe(true)
    expect(await statusSubscription(db, all.token)).toBeNull()
    expect((await listStatusSubscribers(db, org, pageId)).map((s) => s.email).sort()).toEqual([
      'bo@example.com',
      'cy@example.com',
    ])
  })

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
