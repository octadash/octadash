import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/** SCIM tokens start with this, so a leaked one is recognized. */
export const SCIM_TOKEN_PREFIX = 'octa_scim_'

/** The SCIM connection of an organization: every SCIM row it owns carries this id. */
export const scimConnectionId = (orgId: string) => `octadash-${orgId}`

const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export interface ScimTokenInfo {
  id: string
  hint: string
  createdAt: Date
  lastUsedAt: Date | null
}

/** The organization's SCIM token, without the token itself, or null. */
export async function scimTokenOf(db: Db, orgId: string): Promise<ScimTokenInfo | null> {
  const row = await db
    .selectFrom('scim_token')
    .select(['id', 'hint', 'created_at', 'last_used_at'])
    .where('org_id', '=', orgId)
    .executeTakeFirst()
  return row
    ? { id: row.id, hint: row.hint, createdAt: row.created_at, lastUsedAt: row.last_used_at }
    : null
}

/** Makes the organization's token, replacing the old one. The token is shown once. */
export async function makeScimToken(
  db: Db,
  orgId: string,
  userId: string | null,
): Promise<{ token: string; info: ScimTokenInfo }> {
  const token = `${SCIM_TOKEN_PREFIX}${randomBytes(30).toString('base64url')}`
  const values = {
    id: uuidv7(),
    token_hash: digest(token),
    hint: token.slice(-4),
    created_by: userId,
    created_at: new Date(),
    last_used_at: null,
  }
  await db
    .insertInto('scim_token')
    .values({ org_id: orgId, ...values })
    .onConflict((oc) => oc.column('org_id').doUpdateSet(values))
    .execute()
  return {
    token,
    info: { id: values.id, hint: values.hint, createdAt: values.created_at, lastUsedAt: null },
  }
}

/** Stops the organization's token: the directory can't reach Octadash until a new one. */
export async function stopScimToken(db: Db, orgId: string): Promise<boolean> {
  const done = await db.deleteFrom('scim_token').where('org_id', '=', orgId).executeTakeFirst()
  return Number(done.numDeletedRows) > 0
}

/** The organization a token belongs to (and notes the use, at most every 5 minutes). */
export async function findScimToken(
  db: Db,
  token: string,
): Promise<{ id: string; orgId: string } | null> {
  if (!token.startsWith(SCIM_TOKEN_PREFIX)) return null
  const row = await db
    .selectFrom('scim_token')
    .select(['id', 'org_id', 'last_used_at'])
    .where('token_hash', '=', digest(token))
    .executeTakeFirst()
  if (!row) return null
  if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 5 * 60_000) {
    await db
      .updateTable('scim_token')
      .set({ last_used_at: new Date() })
      .where('id', '=', row.id)
      .execute()
  }
  return { id: row.id, orgId: row.org_id }
}
