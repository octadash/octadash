import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import type { StatusImpact, StatusPageLocale, StatusState } from './schema'

/**
 * Public status pages (see docs/product.md, "Status page"). A page belongs to
 * one product or one group and shows only the monitors chosen for it, under
 * the names chosen for it. What reaches the public is: those names, their
 * state, their daily uptime, the incidents people wrote and the maintenance
 * windows. Never a URL, an error, a reason or an emergency.
 */

export const STATUS_STATES: StatusState[] = [
  'investigating',
  'identified',
  'monitoring',
  'resolved',
]
export const STATUS_IMPACTS: StatusImpact[] = ['minor', 'major', 'critical']
export const STATUS_LOCALES: StatusPageLocale[] = ['en', 'pt-BR']
/** Days of bars and of past incidents on a page. */
export const STATUS_HISTORY_DAYS = 90
export const STATUS_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/
/** A host name, lower case, at least one dot: `status.example.com`. */
export const STATUS_DOMAIN =
  /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/

export type StatusScope = { projectId: string } | { groupId: string }

/** `Pagebird Status` → `pagebird-status`, ASCII, within the slug rule. */
export function statusSlug(text: string) {
  const base = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')
  return base.length >= 2 ? base : `status-${base || 'page'}`
}

async function freeSlug(db: Db, wanted: string, exceptId?: string) {
  const base = statusSlug(wanted)
  const taken = new Set(
    (
      await db
        .selectFrom('status_page')
        .select('slug')
        .where('slug', 'like', `${base}%`)
        .$if(Boolean(exceptId), (q) => q.where('id', '!=', exceptId as string))
        .execute()
    ).map((r) => r.slug),
  )
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

/** The products a page covers: its product, or the products of its group now. */
async function scopeProjects(
  db: Db,
  orgId: string,
  page: { project_id: string | null; group_id: string | null },
) {
  if (page.project_id) return [page.project_id]
  if (!page.group_id) return []
  const rows = await db
    .selectFrom('product_group_member')
    .innerJoin('product_group', 'product_group.id', 'product_group_member.group_id')
    .select('product_group_member.project_id')
    .where('product_group.org_id', '=', orgId)
    .where('product_group.id', '=', page.group_id)
    .execute()
  return rows.map((r) => r.project_id)
}

/** Every page of an organization, with what it covers and how many monitors it shows. */
export async function listStatusPages(db: Db, orgId: string) {
  return db
    .selectFrom('status_page as s')
    .leftJoin('project as p', 'p.id', 's.project_id')
    .leftJoin('product_group as g', 'g.id', 's.group_id')
    .select([
      's.id',
      's.slug',
      's.title',
      's.locale',
      's.domain',
      's.published',
      's.email_channel_id',
      's.project_id',
      's.group_id',
      'p.name as project_name',
      'p.slug as project_slug',
      'g.name as group_name',
      'g.slug as group_slug',
      (eb) =>
        eb
          .selectFrom('status_page_component as c')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('c.page_id', '=', 's.id')
          .as('components'),
      (eb) =>
        eb
          .selectFrom('status_incident as i')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('i.page_id', '=', 's.id')
          .where('i.resolved_at', 'is', null)
          .as('open_incidents'),
    ])
    .where('s.org_id', '=', orgId)
    .orderBy('s.title')
    .execute()
}

export type StatusPageRow = Awaited<ReturnType<typeof listStatusPages>>[number]

export async function getStatusPage(db: Db, orgId: string, id: string) {
  const page = (await listStatusPages(db, orgId)).find((p) => p.id === id)
  if (!page) return null
  const [intro, components, monitors] = await Promise.all([
    db.selectFrom('status_page').select('intro').where('id', '=', id).executeTakeFirstOrThrow(),
    db
      .selectFrom('status_page_component')
      .select(['monitor_id', 'name', 'section', 'position'])
      .where('page_id', '=', id)
      .orderBy('position')
      .execute(),
    statusPageMonitors(db, orgId, page),
  ])
  return { ...page, intro: intro.intro, components, monitors }
}

export type StatusPageDetail = NonNullable<Awaited<ReturnType<typeof getStatusPage>>>

/** The monitors a page may show: every monitor of the products it covers. */
export async function statusPageMonitors(
  db: Db,
  orgId: string,
  page: { project_id: string | null; group_id: string | null },
) {
  const projectIds = await scopeProjects(db, orgId, page)
  if (projectIds.length === 0) return []
  return db
    .selectFrom('monitor')
    .innerJoin('project', 'project.id', 'monitor.project_id')
    .select([
      'monitor.id',
      'monitor.name',
      'monitor.kind',
      'monitor.paused',
      'monitor.project_id',
      'project.name as project_name',
    ])
    .where('monitor.org_id', '=', orgId)
    .where('monitor.project_id', 'in', projectIds)
    .orderBy('project.name')
    .orderBy('monitor.created_at')
    .execute()
}

export interface StatusPageInput {
  title: string
  scope: StatusScope
  locale: StatusPageLocale
}

/**
 * Creates an unpublished page. It starts with every monitor of what it covers,
 * under the monitor's name, so the owner only has to read them before
 * publishing. Null when the product or group is not the organization's.
 */
export async function createStatusPage(db: Db, orgId: string, input: StatusPageInput) {
  const scope =
    'projectId' in input.scope
      ? await db
          .selectFrom('project')
          .select(['id', 'slug'])
          .where('org_id', '=', orgId)
          .where('id', '=', input.scope.projectId)
          .executeTakeFirst()
      : await db
          .selectFrom('product_group')
          .select(['id', 'slug'])
          .where('org_id', '=', orgId)
          .where('id', '=', input.scope.groupId)
          .executeTakeFirst()
  if (!scope) return null
  const id = uuidv7()
  const page = {
    project_id: 'projectId' in input.scope ? scope.id : null,
    group_id: 'groupId' in input.scope ? scope.id : null,
  }
  await db
    .insertInto('status_page')
    .values({
      id,
      org_id: orgId,
      ...page,
      slug: await freeSlug(db, scope.slug),
      title: input.title.trim(),
      locale: input.locale,
    })
    .execute()
  const monitors = await statusPageMonitors(db, orgId, page)
  if (monitors.length > 0) {
    await db
      .insertInto('status_page_component')
      .values(
        monitors.map((m, position) => ({
          page_id: id,
          monitor_id: m.id,
          name: m.name.slice(0, 80),
          // On a group page, each product is a section to begin with.
          section: page.group_id ? m.project_name.slice(0, 80) : '',
          position,
        })),
      )
      .execute()
  }
  return id
}

export interface StatusPageSettings {
  title: string
  intro: string | null
  locale: StatusPageLocale
  slug: string
  domain: string | null
  published: boolean
}

/**
 * Saves a page's texts, address, domain and whether it is public. Returns
 * `slug` or `domain` when another page of the install already has it.
 */
export async function updateStatusPage(
  db: Db,
  orgId: string,
  id: string,
  input: StatusPageSettings,
  now = new Date(),
): Promise<'ok' | 'missing' | 'slug' | 'domain'> {
  const clash = await db
    .selectFrom('status_page')
    .select(['slug', 'domain'])
    .where('id', '!=', id)
    .where((eb) =>
      eb.or([
        eb('slug', '=', input.slug),
        ...(input.domain ? [eb('domain', '=', input.domain)] : []),
      ]),
    )
    .executeTakeFirst()
  if (clash) return clash.slug === input.slug ? 'slug' : 'domain'
  const row = await db
    .updateTable('status_page')
    .set({
      title: input.title.trim(),
      intro: input.intro?.trim() || null,
      locale: input.locale,
      slug: input.slug,
      domain: input.domain,
      published: input.published,
      updated_at: now,
    })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return row ? 'ok' : 'missing'
}

export interface StatusComponentInput {
  monitorId: string
  name: string
  section: string
}

/**
 * Replaces the monitors a page shows, in this order. Monitors outside what
 * the page covers are left out. False when the page is not the organization's.
 */
export async function setStatusComponents(
  db: Db,
  orgId: string,
  id: string,
  components: StatusComponentInput[],
) {
  const page = await db
    .selectFrom('status_page')
    .select(['project_id', 'group_id'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  if (!page) return false
  const allowed = new Set((await statusPageMonitors(db, orgId, page)).map((m) => m.id))
  const seen = new Set<string>()
  const kept = components.filter((c) => {
    if (!allowed.has(c.monitorId) || seen.has(c.monitorId) || !c.name.trim()) return false
    seen.add(c.monitorId)
    return true
  })
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('status_page_component').where('page_id', '=', id).execute()
    if (kept.length === 0) return
    await trx
      .insertInto('status_page_component')
      .values(
        kept.map((c, position) => ({
          page_id: id,
          monitor_id: c.monitorId,
          name: c.name.trim().slice(0, 80),
          section: c.section.trim().slice(0, 80),
          position,
        })),
      )
      .execute()
  })
  return true
}

export async function deleteStatusPage(db: Db, orgId: string, id: string) {
  const row = await db
    .deleteFrom('status_page')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/** The pages that cover a product: its own and those of the groups it is in. */
export async function statusPagesForProject(db: Db, orgId: string, projectId: string) {
  return db
    .selectFrom('status_page as s')
    .select(['s.id', 's.title', 's.slug', 's.published'])
    .where('s.org_id', '=', orgId)
    .where((eb) =>
      eb.or([
        eb('s.project_id', '=', projectId),
        eb(
          's.group_id',
          'in',
          eb
            .selectFrom('product_group_member')
            .select('group_id')
            .where('project_id', '=', projectId),
        ),
      ]),
    )
    .orderBy('s.title')
    .execute()
}

// Incidents

export interface StatusIncidentInput {
  title: string
  impact: StatusImpact
  state: StatusState
  body: string
  /** The monitors it affects; they must be ones the page may show. */
  monitorIds: string[]
  /** The emergency it was written from. */
  emergencyId?: string | null
}

export const STATUS_TITLE_MAX = 200
export const STATUS_BODY_MAX = 5000

/** Writes an incident on a page, with its first update. Null when the page is not the organization's. */
export async function createStatusIncident(
  db: Db,
  orgId: string,
  pageId: string,
  input: StatusIncidentInput,
  userId: string | null,
  at = new Date(),
) {
  const page = await db
    .selectFrom('status_page')
    .select(['project_id', 'group_id'])
    .where('org_id', '=', orgId)
    .where('id', '=', pageId)
    .executeTakeFirst()
  if (!page) return null
  const allowed = new Set((await statusPageMonitors(db, orgId, page)).map((m) => m.id))
  const monitorIds = [...new Set(input.monitorIds)].filter((id) => allowed.has(id))
  const id = uuidv7(at.getTime())
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('status_incident')
      .values({
        id,
        org_id: orgId,
        page_id: pageId,
        title: input.title.trim(),
        impact: input.impact,
        state: input.state,
        emergency_id: input.emergencyId ?? null,
        created_by: userId,
        started_at: at,
        resolved_at: input.state === 'resolved' ? at : null,
        updated_at: at,
      })
      .execute()
    if (monitorIds.length > 0) {
      await trx
        .insertInto('status_incident_monitor')
        .values(monitorIds.map((monitor_id) => ({ status_incident_id: id, monitor_id })))
        .execute()
    }
    const updateId = uuidv7(at.getTime())
    await trx
      .insertInto('status_incident_update')
      .values({
        id: updateId,
        status_incident_id: id,
        state: input.state,
        body: input.body.trim(),
        user_id: userId,
        at,
      })
      .execute()
    await notifySubscribers(trx, orgId, updateId, at)
  })
  return id
}

/**
 * Adds an update to an incident and moves it to the update's state. Resolved
 * ends it; an update after that opens it again. False when it is not the
 * organization's.
 */
export async function addStatusUpdate(
  db: Db,
  orgId: string,
  incidentId: string,
  input: { state: StatusState; body: string; impact?: StatusImpact },
  userId: string | null,
  at = new Date(),
) {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('status_incident')
      .set({
        state: input.state,
        resolved_at: input.state === 'resolved' ? at : null,
        updated_at: at,
        ...(input.impact ? { impact: input.impact } : {}),
      })
      .where('org_id', '=', orgId)
      .where('id', '=', incidentId)
      .returning('id')
      .executeTakeFirst()
    if (!row) return false
    const updateId = uuidv7(at.getTime())
    await trx
      .insertInto('status_incident_update')
      .values({
        id: updateId,
        status_incident_id: incidentId,
        state: input.state,
        body: input.body.trim(),
        user_id: userId,
        at,
      })
      .execute()
    await notifySubscribers(trx, orgId, updateId, at)
    return true
  })
}

/** Subscribers of the pages that show the incident hear about this update (the worker sends it). */
async function notifySubscribers(db: Db, orgId: string, updateId: string, at: Date) {
  await db
    .insertInto('status_notification')
    .values({ id: uuidv7(at.getTime()), org_id: orgId, incident_update_id: updateId })
    .execute()
}

export async function deleteStatusIncident(db: Db, orgId: string, id: string) {
  const row = await db
    .deleteFrom('status_incident')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

export interface StatusIncident {
  id: string
  pageId: string
  title: string
  impact: StatusImpact
  state: StatusState
  emergencyId: string | null
  startedAt: Date
  resolvedAt: Date | null
  monitorIds: string[]
  updates: { id: string; state: StatusState; body: string; at: Date }[]
}

/**
 * Incidents shown on a page: the ones written on it and the ones written
 * elsewhere that affect a monitor it shows. Open ones always; resolved ones
 * since `since`. Newest first.
 */
export async function listStatusIncidents(
  db: Db,
  orgId: string,
  page: { id: string; monitorIds: string[] },
  since: Date,
): Promise<StatusIncident[]> {
  const incidents = await db
    .selectFrom('status_incident as i')
    .select([
      'i.id',
      'i.page_id',
      'i.title',
      'i.impact',
      'i.state',
      'i.emergency_id',
      'i.started_at',
      'i.resolved_at',
    ])
    .where('i.org_id', '=', orgId)
    .where((eb) =>
      eb.or([
        eb('i.page_id', '=', page.id),
        ...(page.monitorIds.length > 0
          ? [
              eb(
                'i.id',
                'in',
                eb
                  .selectFrom('status_incident_monitor')
                  .select('status_incident_id')
                  .where('monitor_id', 'in', page.monitorIds),
              ),
            ]
          : []),
      ]),
    )
    .where((eb) => eb.or([eb('i.resolved_at', 'is', null), eb('i.resolved_at', '>=', since)]))
    .orderBy('i.started_at', 'desc')
    .limit(200)
    .execute()
  if (incidents.length === 0) return []
  const ids = incidents.map((i) => i.id)
  const [updates, monitors] = await Promise.all([
    db
      .selectFrom('status_incident_update')
      .select(['id', 'status_incident_id', 'state', 'body', 'at'])
      .where('status_incident_id', 'in', ids)
      .orderBy('at', 'desc')
      .execute(),
    db
      .selectFrom('status_incident_monitor')
      .select(['status_incident_id', 'monitor_id'])
      .where('status_incident_id', 'in', ids)
      .execute(),
  ])
  return incidents.map((i) => ({
    id: i.id,
    pageId: i.page_id,
    title: i.title,
    impact: i.impact,
    state: i.state,
    emergencyId: i.emergency_id,
    startedAt: i.started_at,
    resolvedAt: i.resolved_at,
    monitorIds: monitors.filter((m) => m.status_incident_id === i.id).map((m) => m.monitor_id),
    updates: updates
      .filter((u) => u.status_incident_id === i.id)
      .map((u) => ({ id: u.id, state: u.state, body: u.body, at: u.at })),
  }))
}

// The public side

/** A published page by its path or its own domain; null when there is none. */
export async function findPublicStatusPage(
  db: Db,
  by: { slug: string } | { domain: string },
  options: { unpublished?: boolean } = {},
) {
  const page = await db
    .selectFrom('status_page')
    .selectAll()
    .$if('slug' in by, (q) => q.where('slug', '=', (by as { slug: string }).slug))
    .$if('domain' in by, (q) => q.where('domain', '=', (by as { domain: string }).domain))
    .$if(!options.unpublished, (q) => q.where('published', '=', true))
    .executeTakeFirst()
  if (!page) return null
  const projectIds = await scopeProjects(db, page.org_id, page)
  const components =
    projectIds.length === 0
      ? []
      : await db
          .selectFrom('status_page_component as c')
          .innerJoin('monitor as m', 'm.id', 'c.monitor_id')
          .select([
            'c.monitor_id',
            'c.name',
            'c.section',
            'm.project_id',
            'm.status',
            'm.paused',
            'm.created_at',
          ])
          .where('c.page_id', '=', page.id)
          // A product that left the group leaves its page with it.
          .where('m.project_id', 'in', projectIds)
          .orderBy('c.position')
          .execute()
  return { page, components }
}

/** Every own domain of the install, for the panel to know which hosts are status pages. */
export async function statusPageDomains(db: Db) {
  const rows = await db
    .selectFrom('status_page')
    .select('domain')
    .where('domain', 'is not', null)
    .where('published', '=', true)
    .execute()
  return rows.flatMap((r) => (r.domain ? [r.domain] : []))
}
