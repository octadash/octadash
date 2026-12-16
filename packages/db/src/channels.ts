import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

export interface ChannelInput {
  /** Someone's own channel; left out for the team's. */
  userId?: string | null
  integration: string
  name: string
  locale: string
  config: Record<string, unknown>
  /** Already encrypted. */
  secrets: Record<string, string>
  enabled: boolean
}

/** The team's channels; someone's own channels are left out. */
export function listChannels(db: Db, orgId: string) {
  return db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('user_id', 'is', null)
    .orderBy('created_at')
    .execute()
}

/** Team channels that may receive alerts, for several organizations at once. */
export function listEnabledChannels(db: Db, orgIds: string[]) {
  if (orgIds.length === 0) return Promise.resolve([])
  return db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', 'in', orgIds)
    .where('enabled', '=', true)
    .where('user_id', 'is', null)
    .orderBy('created_at')
    .execute()
}

export type ChannelRow = Awaited<ReturnType<typeof listEnabledChannels>>[number]

/** A team channel. */
export function getChannel(db: Db, orgId: string, channelId: string) {
  return db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', channelId)
    .where('user_id', 'is', null)
    .executeTakeFirst()
}

/** A team channel, or one of this person's own. */
export function getChannelFor(db: Db, orgId: string, userId: string, channelId: string) {
  return db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', channelId)
    .where((eb) => eb.or([eb('user_id', 'is', null), eb('user_id', '=', userId)]))
    .executeTakeFirst()
}

/** This person's own channels, in the order they were added. */
export function listPersonalChannels(db: Db, orgId: string, userId: string) {
  return db
    .selectFrom('channel')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute()
}

export async function createChannel(
  db: Db,
  orgId: string,
  input: ChannelInput & {
    /** Chosen before saving when the chat must know the channel's address first. */
    id?: string
  },
) {
  return db
    .insertInto('channel')
    .values({
      id: input.id ?? uuidv7(),
      org_id: orgId,
      user_id: input.userId ?? null,
      integration: input.integration,
      name: input.name.trim(),
      locale: input.locale,
      config: JSON.stringify(input.config),
      secrets: JSON.stringify(input.secrets),
      enabled: input.enabled,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
}

export async function updateChannel(
  db: Db,
  orgId: string,
  channelId: string,
  input: Omit<ChannelInput, 'integration'>,
) {
  return db
    .updateTable('channel')
    .set({
      name: input.name.trim(),
      locale: input.locale,
      config: JSON.stringify(input.config),
      secrets: JSON.stringify(input.secrets),
      enabled: input.enabled,
      updated_at: new Date(),
    })
    .where('org_id', '=', orgId)
    .where('id', '=', channelId)
    .returningAll()
    .executeTakeFirst()
}

export async function deleteChannel(db: Db, orgId: string, channelId: string) {
  await db.deleteFrom('channel').where('org_id', '=', orgId).where('id', '=', channelId).execute()
}

/** The last message sent to each channel, to show it works (or why it does not). */
export async function lastNotifications(db: Db, orgId: string) {
  const rows = await db
    .selectFrom('notification')
    .select(['channel_id', 'ok', 'error', 'sent_at'])
    .distinctOn('channel_id')
    .where('org_id', '=', orgId)
    .where('channel_id', 'is not', null)
    .orderBy('channel_id')
    .orderBy('sent_at', 'desc')
    .execute()
  return new Map(rows.map((row) => [row.channel_id as string, row]))
}
