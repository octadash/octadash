import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import type { MaintenanceRepeat, StatusImpact, StatusPageLocale, StatusState } from './schema'

/**
 * Email subscribers of a status page. An address subscribes on the public
 * page, confirms from the e-mail it gets (nothing else reaches it before),
 * and leaves with one click from any e-mail. The page's email channel (the
 * owner's own account and sender) writes to it; without one there are no
 * subscriptions. Subscribers hear about incident updates and new maintenance
 * windows that touch a system they follow.
 */

/** Unconfirmed addresses are forgotten after this. */
export const SUBSCRIBER_PENDING_DAYS = 7
/** Notifications and their deliveries are kept this long, then dropped. */
export const STATUS_NOTIFICATION_DAYS = 30
/** A delivery that failed this many times is given up. */
export const STATUS_DELIVERY_ATTEMPTS = 3

const DAY_MS = 86_400_000

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase()
}

function newToken() {
  return randomBytes(24).toString('base64url')
}

/**
 * Subscribes an address to a page, for every system (`monitorIds` null) or
 * the ones given that the page shows. A new or unconfirmed address gets a
 * token to confirm with; one already confirmed is left as it is, so nobody
 * can change someone else's subscription from the form.
 */
export async function subscribeStatus(
  db: Db,
  pageId: string,
  email: string,
  monitorIds: string[] | null,
  now = new Date(),
): Promise<{ state: 'pending'; token: string } | { state: 'confirmed' }> {
  const address = normalizeEmail(email)
  let kept: string[] | null = null
  if (monitorIds && monitorIds.length > 0) {
    const shown = await db
      .selectFrom('status_page_component')
      .select('monitor_id')
      .where('page_id', '=', pageId)
      .where('monitor_id', 'in', monitorIds)
      .execute()
    kept = shown.length > 0 ? shown.map((c) => c.monitor_id) : null
  }
  const existing = await db
    .selectFrom('status_subscriber')
    .select(['id', 'token', 'confirmed_at'])
    .where('page_id', '=', pageId)
    .where(sql`lower(email)`, '=', address)
    .executeTakeFirst()
  if (existing?.confirmed_at) return { state: 'confirmed' }
  if (existing) {
    await db
      .updateTable('status_subscriber')
      .set({ monitor_ids: kept })
      .where('id', '=', existing.id)
      .execute()
    return { state: 'pending', token: existing.token }
  }
  const token = newToken()
  await db
    .insertInto('status_subscriber')
    .values({
      id: uuidv7(now.getTime()),
      page_id: pageId,
      email: address,
      monitor_ids: kept,
      token,
      created_at: now,
    })
    .onConflict((oc) => oc.doNothing())
    .execute()
  return { state: 'pending', token }
}

/** A subscription by its token, with its page; null when there is none. */
export async function statusSubscription(db: Db, token: string) {
  if (!token || token.length > 100) return null
  return (
    (await db
      .selectFrom('status_subscriber as s')
      .innerJoin('status_page as p', 'p.id', 's.page_id')
      .select([
        's.id',
        's.email',
        's.monitor_ids',
        's.confirmed_at',
        'p.id as page_id',
        'p.title',
        'p.slug',
        'p.domain',
        'p.locale',
        'p.published',
      ])
      .where('s.token', '=', token)
      .executeTakeFirst()) ?? null
  )
}

export async function confirmStatusSubscription(db: Db, token: string, now = new Date()) {
  const row = await db
    .updateTable('status_subscriber')
    .set((eb) => ({ confirmed_at: eb.fn.coalesce('confirmed_at', eb.val(now)) }))
    .where('token', '=', token)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/** Leaves a page. True when the token was a subscription. */
export async function unsubscribeStatus(db: Db, token: string) {
  if (!token || token.length > 100) return false
  const row = await db
    .deleteFrom('status_subscriber')
    .where('token', '=', token)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

export interface StatusSubscriberRow {
  id: string
  email: string
  monitorIds: string[] | null
  confirmedAt: Date | null
  createdAt: Date
}

/** A page's subscribers, newest first. Empty when the page is not the organization's. */
export async function listStatusSubscribers(
  db: Db,
  orgId: string,
  pageId: string,
): Promise<StatusSubscriberRow[]> {
  const rows = await db
    .selectFrom('status_subscriber as s')
    .innerJoin('status_page as p', 'p.id', 's.page_id')
    .select(['s.id', 's.email', 's.monitor_ids', 's.confirmed_at', 's.created_at'])
    .where('p.org_id', '=', orgId)
    .where('s.page_id', '=', pageId)
    .orderBy('s.created_at', 'desc')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    monitorIds: r.monitor_ids,
    confirmedAt: r.confirmed_at,
    createdAt: r.created_at,
  }))
}

export async function deleteStatusSubscriber(db: Db, orgId: string, pageId: string, id: string) {
  const row = await db
    .deleteFrom('status_subscriber')
    .where('id', '=', id)
    .where('page_id', '=', pageId)
    .where('page_id', 'in', (eb) =>
      eb.selectFrom('status_page').select('id').where('org_id', '=', orgId),
    )
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/** Sets (or clears) the channel that writes to a page's subscribers. False when the page or channel is not the organization's. */
export async function setStatusEmailChannel(
  db: Db,
  orgId: string,
  pageId: string,
  channelId: string | null,
) {
  if (channelId) {
    const channel = await db
      .selectFrom('channel')
      .select('id')
      .where('org_id', '=', orgId)
      .where('id', '=', channelId)
      .executeTakeFirst()
    if (!channel) return false
  }
  const row = await db
    .updateTable('status_page')
    .set({ email_channel_id: channelId, updated_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', pageId)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

// The worker's side

/** Does a subscriber follow one of these systems? Null follows every one. */
export function follows(subscribed: string[] | null, systems: string[]) {
  if (!subscribed) return true
  return subscribed.some((id) => systems.includes(id))
}

/**
 * Turns waiting notifications into one delivery per subscriber who should
 * hear about it: on every published page with an email channel that shows
 * it, to confirmed addresses that follow a system it touches. An incident
 * that names no system reaches every subscriber of its own page.
 */
export async function expandStatusNotifications(db: Db, now = new Date(), limit = 20) {
  const waiting = await db
    .selectFrom('status_notification')
    .select(['id', 'incident_update_id', 'maintenance_window_id'])
    .where('expanded_at', 'is', null)
    .orderBy('created_at')
    .limit(limit)
    .execute()
  let deliveries = 0
  for (const n of waiting) {
    // Each page that shows it, with the systems of that page it touches; null: all of them.
    const pages = new Map<string, string[] | null>()
    if (n.incident_update_id) {
      const incident = await db
        .selectFrom('status_incident_update as u')
        .innerJoin('status_incident as i', 'i.id', 'u.status_incident_id')
        .select(['i.id', 'i.page_id'])
        .where('u.id', '=', n.incident_update_id)
        .executeTakeFirst()
      if (incident) {
        const monitors = (
          await db
            .selectFrom('status_incident_monitor')
            .select('monitor_id')
            .where('status_incident_id', '=', incident.id)
            .execute()
        ).map((m) => m.monitor_id)
        pages.set(incident.page_id, monitors.length > 0 ? monitors : null)
        if (monitors.length > 0) {
          const shown = await db
            .selectFrom('status_page_component')
            .select(['page_id', 'monitor_id'])
            .where('monitor_id', 'in', monitors)
            .execute()
          for (const c of shown) {
            const list = pages.get(c.page_id)
            if (list === null) continue
            pages.set(c.page_id, [...new Set([...(list ?? []), c.monitor_id])])
          }
        }
      }
    } else if (n.maintenance_window_id) {
      const shown = await db
        .selectFrom('status_page_component as c')
        .innerJoin('monitor as m', 'm.id', 'c.monitor_id')
        .innerJoin('maintenance_target as t', (join) =>
          join
            .onRef('t.project_id', '=', 'm.project_id')
            .on((eb) =>
              eb.or([eb('t.monitor_id', 'is', null), eb('t.monitor_id', '=', eb.ref('m.id'))]),
            ),
        )
        .select(['c.page_id', 'c.monitor_id'])
        .where('t.window_id', '=', n.maintenance_window_id)
        .execute()
      for (const c of shown) pages.set(c.page_id, [...(pages.get(c.page_id) ?? []), c.monitor_id])
    }
    const pageIds = [...pages.keys()]
    const ready =
      pageIds.length === 0
        ? []
        : await db
            .selectFrom('status_page')
            .select('id')
            .where('id', 'in', pageIds)
            .where('published', '=', true)
            .where('email_channel_id', 'is not', null)
            .execute()
    const rows: { notification_id: string; subscriber_id: string; page_id: string }[] = []
    if (ready.length > 0) {
      const subscribers = await db
        .selectFrom('status_subscriber')
        .select(['id', 'page_id', 'monitor_ids'])
        .where(
          'page_id',
          'in',
          ready.map((p) => p.id),
        )
        .where('confirmed_at', 'is not', null)
        .execute()
      for (const s of subscribers) {
        const systems = pages.get(s.page_id)
        if (systems === undefined) continue
        if (systems === null || follows(s.monitor_ids, systems))
          rows.push({ notification_id: n.id, subscriber_id: s.id, page_id: s.page_id })
      }
    }
    await db.transaction().execute(async (trx) => {
      if (rows.length > 0) {
        await trx
          .insertInto('status_delivery')
          .values(rows)
          .onConflict((oc) => oc.doNothing())
          .execute()
      }
      await trx
        .updateTable('status_notification')
        .set({ expanded_at: now })
        .where('id', '=', n.id)
        .execute()
    })
    deliveries += rows.length
  }
  return { notifications: waiting.length, deliveries }
}

export interface StatusDelivery {
  notificationId: string
  subscriberId: string
  email: string
  token: string
  page: {
    id: string
    orgId: string
    title: string
    slug: string
    domain: string | null
    locale: StatusPageLocale
    emailChannelId: string
  }
  incident: {
    title: string
    impact: StatusImpact
    state: StatusState
    body: string
    at: Date
    /** The systems it affects, by the names this page gives them. */
    systems: string[]
  } | null
  maintenance: {
    title: string
    body: string | null
    startsAt: Date
    endsAt: Date
    repeat: MaintenanceRepeat | null
    /** The organization's time zone, which the e-mail writes the times in. */
    timeZone: string
  } | null
}

/** Deliveries waiting to be sent, oldest first, with what the e-mail says. */
export async function takeStatusDeliveries(db: Db, limit = 100): Promise<StatusDelivery[]> {
  const rows = await db
    .selectFrom('status_delivery as d')
    .innerJoin('status_notification as n', 'n.id', 'd.notification_id')
    .innerJoin('status_subscriber as s', 's.id', 'd.subscriber_id')
    .innerJoin('status_page as p', 'p.id', 'd.page_id')
    .leftJoin('status_incident_update as u', 'u.id', 'n.incident_update_id')
    .leftJoin('status_incident as i', 'i.id', 'u.status_incident_id')
    .leftJoin('maintenance_window as w', 'w.id', 'n.maintenance_window_id')
    .leftJoin('organization_settings as o', 'o.org_id', 'p.org_id')
    .select([
      'o.time_zone as org_time_zone',
      'd.notification_id',
      'd.subscriber_id',
      's.email',
      's.token',
      'p.id as page_id',
      'p.org_id',
      'p.title as page_title',
      'p.slug',
      'p.domain',
      'p.locale',
      'p.email_channel_id',
      'i.id as incident_id',
      'i.title as incident_title',
      'i.impact',
      'u.state',
      'u.body as update_body',
      'u.at as update_at',
      'w.title as window_title',
      'w.body as window_body',
      'w.starts_at',
      'w.ends_at',
      'w.repeat',
      'w.time_zone',
    ])
    .where('d.sent_at', 'is', null)
    .where('d.attempts', '<', STATUS_DELIVERY_ATTEMPTS)
    .where('p.email_channel_id', 'is not', null)
    .where('s.confirmed_at', 'is not', null)
    .orderBy('n.created_at')
    .limit(limit)
    .execute()
  const incidentIds = [...new Set(rows.flatMap((r) => (r.incident_id ? [r.incident_id] : [])))]
  const names =
    incidentIds.length === 0
      ? []
      : await db
          .selectFrom('status_incident_monitor as im')
          .innerJoin('status_page_component as c', 'c.monitor_id', 'im.monitor_id')
          .select(['im.status_incident_id', 'c.page_id', 'c.name'])
          .where('im.status_incident_id', 'in', incidentIds)
          .orderBy('c.position')
          .execute()
  return rows.map((r) => ({
    notificationId: r.notification_id,
    subscriberId: r.subscriber_id,
    email: r.email,
    token: r.token,
    page: {
      id: r.page_id,
      orgId: r.org_id,
      title: r.page_title,
      slug: r.slug,
      domain: r.domain,
      locale: r.locale,
      emailChannelId: r.email_channel_id as string,
    },
    incident:
      r.incident_id && r.incident_title && r.impact && r.state && r.update_at
        ? {
            title: r.incident_title,
            impact: r.impact,
            state: r.state,
            body: r.update_body ?? '',
            at: r.update_at,
            systems: names
              .filter((x) => x.status_incident_id === r.incident_id && x.page_id === r.page_id)
              .map((x) => x.name),
          }
        : null,
    maintenance:
      r.window_title && r.starts_at && r.ends_at
        ? {
            title: r.window_title,
            body: r.window_body,
            startsAt: r.starts_at,
            endsAt: r.ends_at,
            repeat: r.repeat,
            timeZone: r.time_zone ?? r.org_time_zone ?? 'UTC',
          }
        : null,
  }))
}

/** Marks a delivery sent, or counts a failed try. */
export async function recordStatusDelivery(
  db: Db,
  delivery: { notificationId: string; subscriberId: string },
  error: string | null,
  now = new Date(),
) {
  await db
    .updateTable('status_delivery')
    .set((eb) => ({
      attempts: eb('attempts', '+', 1),
      sent_at: error ? null : now,
      error: error ? error.slice(0, 500) : null,
    }))
    .where('notification_id', '=', delivery.notificationId)
    .where('subscriber_id', '=', delivery.subscriberId)
    .execute()
}

/** Forgets unconfirmed addresses and old notifications. */
export async function sweepStatusSubscriptions(db: Db, now = new Date()) {
  await db
    .deleteFrom('status_subscriber')
    .where('confirmed_at', 'is', null)
    .where('created_at', '<', new Date(now.getTime() - SUBSCRIBER_PENDING_DAYS * DAY_MS))
    .execute()
  await db
    .deleteFrom('status_notification')
    .where('created_at', '<', new Date(now.getTime() - STATUS_NOTIFICATION_DAYS * DAY_MS))
    .execute()
}

/** How many confirmed and waiting subscribers each page has. */
export async function countStatusSubscribers(db: Db, pageIds: string[]) {
  if (pageIds.length === 0) return new Map<string, { confirmed: number; pending: number }>()
  const rows = await db
    .selectFrom('status_subscriber')
    .select((eb) => [
      'page_id',
      eb.fn.count<string>('id').filterWhere('confirmed_at', 'is not', null).as('confirmed'),
      eb.fn.count<string>('id').filterWhere('confirmed_at', 'is', null).as('pending'),
    ])
    .where('page_id', 'in', pageIds)
    .groupBy('page_id')
    .execute()
  return new Map(
    rows.map((r) => [r.page_id, { confirmed: Number(r.confirmed), pending: Number(r.pending) }]),
  )
}
