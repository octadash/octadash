import type { ChannelRow } from './channels'
import type { Db } from './client'
import { listGroups } from './groups'
import { listMemberAccess, seesEverything, visibleProjectIds } from './member-access'
import { listProjects } from './projects'

/**
 * What each person hears about, and where. The team's channels keep
 * receiving what the alert rules send them; on top of that, each person picks
 * topics and where each one reaches them: their account's e-mail (sent
 * through the organization's e-mail channel) or their own channels (a Telegram
 * chat of theirs, a webhook). They can limit it to some products.
 */
export const PERSON_TOPICS = [
  'emergency',
  'signal',
  'notice',
  'summary',
  'mention',
  'page',
] as const
export type PersonTopic = (typeof PERSON_TOPICS)[number]

/** "email", or the id of one of the person's own channels. */
export type PersonDestination = string
export const EMAIL = 'email'

/**
 * With nothing chosen: a mention and a call from the on-call schedule reach
 * the person by e-mail; emergencies, signals, notices and the summary go to
 * the team's channels only, as before.
 */
export const PERSON_DEFAULTS: Record<PersonTopic, PersonDestination[]> = {
  emergency: [],
  signal: [],
  notice: [],
  summary: [],
  mention: [EMAIL],
  page: [EMAIL],
}

export interface PersonSettings {
  /** Only these products; null for every product. */
  projectIds: string[] | null
  routes: Record<PersonTopic, PersonDestination[]>
}

export function isPersonTopic(value: string): value is PersonTopic {
  return (PERSON_TOPICS as readonly string[]).includes(value)
}

/** The saved routes over the defaults, each topic a list of unique destinations. */
export function cleanRoutes(saved: unknown): Record<PersonTopic, PersonDestination[]> {
  const raw = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>
  const out = { ...PERSON_DEFAULTS }
  for (const topic of PERSON_TOPICS) {
    const value = raw[topic]
    if (Array.isArray(value)) {
      out[topic] = [...new Set(value.filter((v): v is string => typeof v === 'string'))]
    }
  }
  return out
}

export async function getPersonSettings(
  db: Db,
  orgId: string,
  userId: string,
): Promise<PersonSettings> {
  const row = await db
    .selectFrom('person_notification')
    .select(['project_ids', 'routes'])
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  return { projectIds: row?.project_ids ?? null, routes: cleanRoutes(row?.routes) }
}

/**
 * Saves a person's choices. Destinations that are not "email" or one of their
 * own channels, and products not in the organization, are dropped.
 */
export async function savePersonSettings(
  db: Db,
  orgId: string,
  userId: string,
  settings: PersonSettings,
) {
  const own = new Set(
    (
      await db
        .selectFrom('channel')
        .select('id')
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .execute()
    ).map((c) => c.id),
  )
  const routes = cleanRoutes(settings.routes)
  for (const topic of PERSON_TOPICS) {
    routes[topic] = routes[topic].filter((d) => d === EMAIL || own.has(d))
  }
  let projectIds: string[] | null = null
  if (settings.projectIds) {
    const known = new Set(
      (await db.selectFrom('project').select('id').where('org_id', '=', orgId).execute()).map(
        (p) => p.id,
      ),
    )
    projectIds = [...new Set(settings.projectIds)].filter((id) => known.has(id))
  }
  await db
    .insertInto('person_notification')
    .values({
      org_id: orgId,
      user_id: userId,
      project_ids: projectIds,
      routes: JSON.stringify(routes),
    })
    .onConflict((oc) =>
      oc.columns(['org_id', 'user_id']).doUpdateSet({
        project_ids: projectIds,
        routes: JSON.stringify(routes),
        updated_at: new Date(),
      }),
    )
    .execute()
}

/** One person to reach about a topic: their address, and their own channels chosen for it. */
export interface PersonTarget {
  orgId: string
  userId: string
  name: string
  /** Their account's address, when "email" is chosen for the topic. */
  email: string | null
  channels: ChannelRow[]
  /** Only these products; null for every product. */
  projectIds: string[] | null
  /** The areas their limit opens; null for every area. */
  areas: string[] | null
}

/**
 * The members of the organizations who chose to hear about a topic, with
 * where. `userIds` narrows it to some people (a mention); without it, every
 * member (an emergency). A person who left the organization is never reached.
 */
export async function personTargets(
  db: Db,
  orgIds: string[],
  topic: PersonTopic,
  userIds?: string[],
): Promise<PersonTarget[]> {
  if (orgIds.length === 0 || (userIds && userIds.length === 0)) return []
  let query = db
    .selectFrom('auth_member')
    .innerJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .leftJoin('person_notification', (join) =>
      join
        .onRef('person_notification.user_id', '=', 'auth_member.userId')
        .onRef('person_notification.org_id', '=', 'auth_member.organizationId'),
    )
    .select([
      'auth_member.organizationId as org_id',
      'auth_member.userId as user_id',
      'auth_member.role',
      'auth_user.name',
      'auth_user.email',
      'person_notification.project_ids',
      'person_notification.routes',
    ])
    .where('auth_member.organizationId', 'in', orgIds)
  if (userIds) query = query.where('auth_member.userId', 'in', userIds)
  const rows = await query.execute()
  const wanted = rows
    .map((row) => ({ row, routes: cleanRoutes(row.routes)[topic] }))
    .filter(({ routes }) => routes.length > 0)
  if (wanted.length === 0) return []
  const channelIds = [...new Set(wanted.flatMap(({ routes }) => routes.filter((d) => d !== EMAIL)))]
  const channels = channelIds.length
    ? await db
        .selectFrom('channel')
        .selectAll()
        .where('id', 'in', channelIds)
        .where('enabled', '=', true)
        .where('user_id', 'is not', null)
        .execute()
    : []
  // A member limited to some products hears only about those, whatever they chose.
  const visible = new Map<string, string[]>()
  const areasOf = new Map<string, string[]>()
  const limitedOrgs = [
    ...new Set(wanted.filter(({ row }) => !seesEverything(row.role)).map(({ row }) => row.org_id)),
  ]
  for (const orgId of limitedOrgs) {
    const [limits, projects, groups] = await Promise.all([
      listMemberAccess(db, orgId),
      listProjects(db, orgId),
      listGroups(db, orgId),
    ])
    for (const [userId, access] of limits) {
      if (!access.allProducts) {
        visible.set(`${orgId}:${userId}`, visibleProjectIds(access, projects, groups))
      }
      if (access.areas) areasOf.set(`${orgId}:${userId}`, access.areas)
    }
  }
  return wanted.map(({ row, routes }) => {
    const limit = seesEverything(row.role) ? undefined : visible.get(`${row.org_id}:${row.user_id}`)
    const chosen = row.project_ids ?? null
    return {
      orgId: row.org_id,
      userId: row.user_id,
      name: row.name || row.email,
      email: routes.includes(EMAIL) ? row.email : null,
      channels: channels.filter(
        (c) => routes.includes(c.id) && c.user_id === row.user_id && c.org_id === row.org_id,
      ),
      projectIds: limit ? (chosen ? chosen.filter((id) => limit.includes(id)) : limit) : chosen,
      areas: seesEverything(row.role)
        ? null
        : (areasOf.get(`${row.org_id}:${row.user_id}`) ?? null),
    }
  })
}

/** Whether a person hears about a product. */
export const coversProduct = (target: { projectIds: string[] | null }, projectId: string) =>
  target.projectIds === null || target.projectIds.includes(projectId)

/**
 * The team e-mail channel that carries personal e-mails (and invitations):
 * the first enabled SMTP or Resend channel, or none.
 */
export async function findEmailChannel(db: Db, orgId: string): Promise<ChannelRow | null> {
  const row = await db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('user_id', 'is', null)
    .where('enabled', '=', true)
    .where('integration', 'in', ['smtp', 'resend'])
    .orderBy('created_at')
    .executeTakeFirst()
  return row ?? null
}
