import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import { cleanScopes, type TokenScopes } from './token-scopes'

export const TOKEN_PREFIX = 'oct_'
const PREFIX = TOKEN_PREFIX

export function hashToken(token: string) {
  return createHash('sha256').update(`octadash:api:${token}`).digest('hex')
}

/** Whether a string looks like an Octadash token, before any database read. */
export function isApiToken(value: string): boolean {
  return /^oct_[A-Za-z0-9_-]{32}$/.test(value)
}

/** Makes a token and returns it: shown once, never stored. */
export async function createApiToken(
  db: Db,
  orgId: string,
  userId: string | null,
  name: string,
  scopes: TokenScopes,
): Promise<string> {
  const token = `${PREFIX}${randomBytes(24).toString('base64url')}`
  await db
    .insertInto('api_token')
    .values({
      id: uuidv7(),
      org_id: orgId,
      name: name.trim().slice(0, 80) || 'Token',
      token_hash: hashToken(token),
      prefix: token.slice(0, PREFIX.length + 4),
      created_by: userId,
      scopes: JSON.stringify(cleanScopes(scopes)),
    })
    .execute()
  return token
}

/** Every token of an organization, newest first, without the secret. */
export async function listApiTokens(db: Db, orgId: string) {
  const rows = await db
    .selectFrom('api_token')
    .leftJoin('auth_user', 'auth_user.id', 'api_token.created_by')
    .select([
      'api_token.id',
      'api_token.name',
      'api_token.prefix',
      'api_token.created_at',
      'api_token.last_used_at',
      'api_token.revoked_at',
      'api_token.scopes',
      'api_token.client_id',
      'auth_user.name as created_by_name',
    ])
    .where('api_token.org_id', '=', orgId)
    .orderBy('api_token.created_at', 'desc')
    .execute()
  return rows.map((row) => ({ ...row, scopes: cleanScopes(row.scopes) }))
}

/** Stops a token or a connected app at once; an app's refresh token dies with it. */
export async function revokeApiToken(db: Db, orgId: string, id: string): Promise<void> {
  await db
    .updateTable('api_token')
    .set({ revoked_at: new Date(), refresh_hash: null })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .where('revoked_at', 'is', null)
    .execute()
}

/**
 * The organization and scope of a working token, or null. Marks it used, at
 * most once a minute, so the list shows when it was last used; the ingest,
 * which only reads Postgres, passes `markUsed: false`.
 */
export async function findApiToken(
  db: Db,
  token: string,
  options: { markUsed?: boolean } = {},
): Promise<{
  orgId: string
  scopes: TokenScopes
  tokenId: string
  /** Who made the token or approved the app. */
  createdBy: string | null
} | null> {
  if (!isApiToken(token)) return null
  const row = await db
    .selectFrom('api_token')
    .select(['id', 'org_id', 'last_used_at', 'scopes', 'created_by'])
    .where('token_hash', '=', hashToken(token))
    .where('revoked_at', 'is', null)
    .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())]))
    .executeTakeFirst()
  if (!row) return null
  const stale = !row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000
  if (options.markUsed !== false && stale) {
    await db
      .updateTable('api_token')
      .set({ last_used_at: new Date() })
      .where('id', '=', row.id)
      .execute()
  }
  return {
    orgId: row.org_id,
    scopes: cleanScopes(row.scopes),
    tokenId: row.id,
    createdBy: row.created_by,
  }
}
