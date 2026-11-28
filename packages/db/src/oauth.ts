import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import { hashToken, TOKEN_PREFIX } from './api-tokens'
import type { Db } from './client'
import { cleanScopes, type TokenScopes } from './token-scopes'

/**
 * The OAuth side of the MCP server: apps register (or are read from their
 * metadata address), the person approves one with the access they choose, and
 * the app trades the code for tokens. An approved app is an `api_token` row,
 * so it is listed and revoked like a manual token.
 */

export type ClientAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post'

/** An access token lasts an hour; the refresh token two months from its last use. */
export const ACCESS_SECONDS = 3600
export const REFRESH_DAYS = 60
export const CODE_SECONDS = 60

const REFRESH_PREFIX = 'ocr_'
const random = () => randomBytes(24).toString('base64url')
const sha256 = (value: string) => createHash('sha256').update(value).digest()

/**
 * Where an app may send the person back: https, http only to this computer
 * (127.0.0.1, localhost, [::1]) and an app's own scheme (cursor://,
 * vscode://). Never javascript:, data: or file:, and never a fragment.
 */
export function isAllowedRedirect(value: string): boolean {
  if (value.length > 2000) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.hash) return false
  const scheme = url.protocol.slice(0, -1)
  if (scheme === 'https') return true
  if (scheme === 'http')
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname.toLowerCase())
  if (
    ['javascript', 'data', 'file', 'blob', 'about', 'vbscript', 'ftp', 'ws', 'wss'].includes(scheme)
  )
    return false
  return /^[a-z][a-z0-9+.-]*$/.test(scheme)
}

/**
 * Whether a redirect matches one registered. Exact, except that a loopback
 * address may use any port, as native apps pick one when they start
 * (RFC 8252, section 7.3).
 */
export function redirectMatches(registered: string[], value: string): boolean {
  if (registered.includes(value)) return true
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
    return false
  return registered.some((r) => {
    try {
      const reg = new URL(r)
      return (
        reg.protocol === 'http:' &&
        reg.hostname === url.hostname &&
        reg.pathname === url.pathname &&
        reg.search === url.search
      )
    } catch {
      return false
    }
  })
}

/** PKCE S256: base64url(sha256(verifier)) equals the challenge sent at the start. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const computed = Buffer.from(sha256(verifier).toString('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

const secretHash = (secret: string) => sha256(`octadash:client:${secret}`).toString('hex')

export interface OauthClient {
  id: string
  name: string
  redirectUris: string[]
  authMethod: ClientAuthMethod
  fromMetadata: boolean
  fetchedAt: Date | null
}

/** Dynamic registration (RFC 7591). A secret only for apps that ask to use one. */
export async function registerClient(
  db: Db,
  input: { name: string; redirectUris: string[]; authMethod: ClientAuthMethod },
): Promise<{ id: string; secret: string | null }> {
  const id = `octc_${random()}`
  const secret = input.authMethod === 'none' ? null : `ocs_${random()}`
  await db
    .insertInto('oauth_client')
    .values({
      id,
      name: input.name.trim().slice(0, 100) || 'AI app',
      redirect_uris: input.redirectUris,
      auth_method: input.authMethod,
      secret_hash: secret ? secretHash(secret) : null,
    })
    .execute()
  return { id, secret }
}

/** An app read from its metadata address, kept to compare later requests. */
export async function saveMetadataClient(
  db: Db,
  input: { id: string; name: string; redirectUris: string[] },
): Promise<void> {
  const values = {
    name: input.name.trim().slice(0, 100) || 'AI app',
    redirect_uris: input.redirectUris,
    fetched_at: new Date(),
  }
  await db
    .insertInto('oauth_client')
    .values({ id: input.id, auth_method: 'none', from_metadata: true, ...values })
    .onConflict((oc) => oc.column('id').doUpdateSet(values))
    .execute()
}

export async function getClient(db: Db, id: string): Promise<OauthClient | null> {
  const row = await db
    .selectFrom('oauth_client')
    .select(['id', 'name', 'redirect_uris', 'auth_method', 'from_metadata', 'fetched_at'])
    .where('id', '=', id)
    .executeTakeFirst()
  return row
    ? {
        id: row.id,
        name: row.name,
        redirectUris: row.redirect_uris,
        authMethod: row.auth_method,
        fromMetadata: row.from_metadata,
        fetchedAt: row.fetched_at,
      }
    : null
}

/** True when the app needs no secret, or sent the right one. */
export async function clientSecretMatches(
  db: Db,
  id: string,
  secret: string | null,
): Promise<boolean> {
  const row = await db
    .selectFrom('oauth_client')
    .select(['auth_method', 'secret_hash'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) return false
  if (row.auth_method === 'none') return true
  if (!secret || !row.secret_hash) return false
  const a = Buffer.from(secretHash(secret))
  const b = Buffer.from(row.secret_hash)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The code the browser carries back to the app, after the person approves. */
export async function createCode(
  db: Db,
  input: {
    clientId: string
    orgId: string
    userId: string
    redirectUri: string
    codeChallenge: string
    scopes: TokenScopes
  },
  now = new Date(),
): Promise<string> {
  const code = `occ_${random()}`
  await db
    .insertInto('oauth_code')
    .values({
      code_hash: hashToken(code),
      client_id: input.clientId,
      org_id: input.orgId,
      user_id: input.userId,
      redirect_uri: input.redirectUri,
      code_challenge: input.codeChallenge,
      scopes: JSON.stringify(cleanScopes(input.scopes)),
      expires_at: new Date(now.getTime() + CODE_SECONDS * 1000),
    })
    .execute()
  return code
}

export interface IssuedTokens {
  accessToken: string
  refreshToken: string
  expiresIn: number
}

async function newTokens(now: Date) {
  const accessToken = `${TOKEN_PREFIX}${random()}`
  const refreshToken = `${REFRESH_PREFIX}${random()}`
  return {
    accessToken,
    refreshToken,
    set: {
      token_hash: hashToken(accessToken),
      prefix: accessToken.slice(0, TOKEN_PREFIX.length + 4),
      expires_at: new Date(now.getTime() + ACCESS_SECONDS * 1000),
      refresh_hash: hashToken(refreshToken),
      refresh_expires_at: new Date(now.getTime() + REFRESH_DAYS * 86_400_000),
    },
  }
}

/**
 * Trades a code for the app's tokens: once, within its minute, for the same
 * app and address, with the PKCE verifier. The approved app becomes a row in
 * the organization's tokens, named after the app.
 */
export async function redeemCode(
  db: Db,
  input: { code: string; clientId: string; redirectUri: string; verifier: string },
  now = new Date(),
): Promise<IssuedTokens | null> {
  const row = await db
    .updateTable('oauth_code')
    .set({ used_at: now })
    .where('code_hash', '=', hashToken(input.code))
    .where('used_at', 'is', null)
    .where('expires_at', '>', now)
    .returningAll()
    .executeTakeFirst()
  if (!row) return null
  if (row.client_id !== input.clientId || row.redirect_uri !== input.redirectUri) return null
  if (!pkceMatches(input.verifier, row.code_challenge)) return null
  const client = await getClient(db, row.client_id)
  const tokens = await newTokens(now)
  await db
    .insertInto('api_token')
    .values({
      id: uuidv7(),
      org_id: row.org_id,
      name: client?.name ?? 'AI app',
      created_by: row.user_id,
      scopes: JSON.stringify(cleanScopes(row.scopes)),
      client_id: row.client_id,
      ...tokens.set,
    })
    .execute()
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: ACCESS_SECONDS,
  }
}

/**
 * A new access token for an app still connected, and a new refresh token
 * (the old one stops working). Null when it was revoked, expired or belongs to
 * another app.
 */
export async function refreshTokens(
  db: Db,
  input: { refreshToken: string; clientId: string },
  now = new Date(),
): Promise<IssuedTokens | null> {
  if (!input.refreshToken.startsWith(REFRESH_PREFIX)) return null
  const tokens = await newTokens(now)
  const row = await db
    .updateTable('api_token')
    .set(tokens.set)
    .where('refresh_hash', '=', hashToken(input.refreshToken))
    .where('client_id', '=', input.clientId)
    .where('revoked_at', 'is', null)
    .where('refresh_expires_at', '>', now)
    .returning('id')
    .executeTakeFirst()
  if (!row) return null
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: ACCESS_SECONDS,
  }
}

/** Codes past their minute and apps that registered but were never approved, after a day. */
export async function sweepOauth(db: Db, now = new Date()) {
  await db.deleteFrom('oauth_code').where('expires_at', '<', now).execute()
  await db
    .deleteFrom('oauth_client')
    .where('created_at', '<', new Date(now.getTime() - 86_400_000))
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('api_token')
            .select('api_token.id')
            .whereRef('api_token.client_id', '=', 'oauth_client.id'),
        ),
      ),
    )
    .execute()
}
