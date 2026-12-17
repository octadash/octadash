import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

/**
 * A channel by id alone, for the address its chat calls when a button is
 * pressed. The chat's own signature (or Telegram's secret) proves the call;
 * the organization comes from the channel.
 */
export function getChannelById(db: Db, channelId: string) {
  return db.selectFrom('channel').selectAll().where('id', '=', channelId).executeTakeFirst()
}

/**
 * The emergencies a message was about, from the id its buttons carry. Only a
 * message this channel sent counts, so a press can never reach another
 * organization's emergencies.
 */
export async function notificationIncidents(db: Db, channelId: string, ref: string) {
  const row = await db
    .selectFrom('notification')
    .select(['org_id', 'incident_ids'])
    .where('id', '=', ref)
    .where('channel_id', '=', channelId)
    .where('event', '=', 'open')
    .executeTakeFirst()
  return row ? { orgId: row.org_id, incidentIds: row.incident_ids } : null
}

/**
 * The open ones among these emergencies, of the products the person sees
 * (`null`: every product).
 */
export async function openIncidentIds(
  db: Db,
  orgId: string,
  ids: string[],
  projectIds: string[] | null = null,
) {
  if (ids.length === 0 || projectIds?.length === 0) return []
  let query = db
    .selectFrom('incident')
    .select('id')
    .where('org_id', '=', orgId)
    .where('id', 'in', ids)
    .where('resolved_at', 'is', null)
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  const rows = await query.execute()
  return rows.map((row) => row.id)
}

/**
 * Emergencies named by a link (an e-mail's "I'm on it"), oldest first, with
 * their product and who took each, for the page that asks to confirm.
 */
export function emergenciesNamed(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([])
  return db
    .selectFrom('incident')
    .innerJoin('project', 'project.id', 'incident.project_id')
    .leftJoin('auth_user', (join) =>
      join.on(sql<boolean>`auth_user.id::text = incident.acknowledged_by::text`),
    )
    .select([
      'incident.id',
      'incident.kind',
      'incident.data',
      'incident.resolved_at',
      'incident.acknowledged_by',
      'project.name as product',
      'auth_user.name as taker',
    ])
    .where('incident.org_id', '=', orgId)
    .where('incident.id', 'in', ids)
    .orderBy('incident.started_at')
    .execute()
}

/**
 * The member a chat person is linked to, while they are still in the
 * organization. Someone who left keeps no power through an old link.
 */
export async function chatMember(db: Db, orgId: string, integration: string, externalId: string) {
  return db
    .selectFrom('chat_link')
    .innerJoin('auth_member', (join) =>
      join
        .onRef('auth_member.userId', '=', 'chat_link.user_id')
        .on('auth_member.organizationId', '=', orgId),
    )
    .innerJoin('auth_user', 'auth_user.id', 'chat_link.user_id')
    .select(['chat_link.user_id', 'auth_member.role', 'auth_user.name'])
    .where('chat_link.org_id', '=', orgId)
    .where('chat_link.integration', '=', integration)
    .where('chat_link.external_id', '=', externalId)
    .executeTakeFirst()
}

/** Links a chat person to a member, replacing whoever they were linked to before. */
export async function saveChatLink(
  db: Db,
  input: { orgId: string; integration: string; externalId: string; name: string; userId: string },
) {
  await db
    .insertInto('chat_link')
    .values({
      id: uuidv7(),
      org_id: input.orgId,
      integration: input.integration,
      external_id: input.externalId,
      external_name: input.name.slice(0, 200) || input.externalId,
      user_id: input.userId,
    })
    .onConflict((oc) =>
      oc.columns(['org_id', 'integration', 'external_id']).doUpdateSet({
        user_id: input.userId,
        external_name: input.name.slice(0, 200) || input.externalId,
      }),
    )
    .execute()
}

/** A person's chat links in one organization, for their profile. */
export function listChatLinks(db: Db, orgId: string, userId: string) {
  return db
    .selectFrom('chat_link')
    .select(['id', 'integration', 'external_name', 'created_at'])
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute()
}

/** Removes one of the person's own links: their presses then ask to link again. */
export async function deleteChatLink(db: Db, orgId: string, userId: string, id: string) {
  await db
    .deleteFrom('chat_link')
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .where('id', '=', id)
    .execute()
}

/**
 * Where a message's emergencies stand, as its chat message should show it:
 * who took them, and whether all are over (closed by hand, by whom, or
 * resolved by themselves). `key` changes exactly when the message should.
 */
export interface ChatState {
  key: string
  takers: string[]
  over: boolean
  closedBy: string | null
}

export async function chatStateOf(db: Db, incidentIds: string[]): Promise<ChatState> {
  if (incidentIds.length === 0) return { key: 'over:', takers: [], over: true, closedBy: null }
  const [incidents, events] = await Promise.all([
    db
      .selectFrom('incident')
      .select(['id', 'resolved_at'])
      .where('id', 'in', incidentIds)
      .execute(),
    db
      .selectFrom('incident_event')
      .leftJoin('auth_user', 'auth_user.id', 'incident_event.user_id')
      .select(['incident_event.kind', 'incident_event.user_id', 'auth_user.name'])
      .where('incident_event.incident_id', 'in', incidentIds)
      .where('incident_event.kind', 'in', ['took', 'closed'])
      .orderBy('incident_event.at')
      .execute(),
  ])
  const over = incidents.length > 0 && incidents.every((incident) => incident.resolved_at !== null)
  const takers: string[] = []
  for (const event of events) {
    const name = event.name ?? ''
    if (event.kind === 'took' && name && !takers.includes(name)) takers.push(name)
  }
  const closed = events.filter((event) => event.kind === 'closed')
  const closedBy = over ? (closed.at(-1)?.name ?? null) : null
  return {
    key: over ? `over:${closedBy ?? ''}` : `took:${takers.join(',')}`,
    takers,
    over,
    closedBy,
  }
}

/** Messages with buttons that may still need to follow their emergency (the last 7 days). */
export function openChatMessages(db: Db, since: Date) {
  return db
    .selectFrom('notification')
    .innerJoin('channel', 'channel.id', 'notification.channel_id')
    .select([
      'notification.id',
      'notification.incident_ids',
      'notification.chat_ref',
      'notification.chat_message',
      'notification.chat_state',
      'channel.id as channel_id',
      'channel.integration',
      'channel.config',
      'channel.secrets',
      'channel.locale',
      'channel.enabled',
    ])
    .where('notification.chat_ref', 'is not', null)
    .where('notification.chat_over', '=', false)
    .where('notification.sent_at', '>=', since)
    .orderBy('notification.sent_at')
    .limit(500)
    .execute()
}

/** Records what a message shows now; `over` stops it from being looked at again. */
export async function setChatState(db: Db, notificationId: string, state: ChatState) {
  await db
    .updateTable('notification')
    .set({ chat_state: state.key, chat_over: state.over })
    .where('id', '=', notificationId)
    .execute()
}

/** A message gave up following its emergency (the chat would not edit it). */
export async function stopChatMessage(db: Db, notificationId: string) {
  await db
    .updateTable('notification')
    .set({ chat_over: true })
    .where('id', '=', notificationId)
    .execute()
}
