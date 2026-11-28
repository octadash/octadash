import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findApiToken, listApiTokens, revokeApiToken } from './api-tokens'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import {
  clientSecretMatches,
  createCode,
  getClient,
  redeemCode,
  refreshTokens,
  registerClient,
  saveMetadataClient,
  sweepOauth,
} from './oauth'
import { TOKEN_PRESETS } from './token-scopes'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000003b1'
const user = '00000000-0000-4000-8000-0000000003b2'
const redirect = 'http://127.0.0.1/callback'
const verifier = 'v'.repeat(50)
const challenge = createHash('sha256').update(verifier).digest('base64url')

describe.skipIf(!url)('OAuth for the MCP server (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clients: string[] = []

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('api_token').where('org_id', '=', org).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('api_token').where('org_id', '=', org).execute()
    if (clients.length > 0) await db.deleteFrom('oauth_client').where('id', 'in', clients).execute()
    await pool.end()
  })

  it('registers an app, trades a code once for tokens, refreshes and stops when revoked', async () => {
    const { id, secret } = await registerClient(db, {
      name: 'Claude',
      redirectUris: [redirect],
      authMethod: 'none',
    })
    clients.push(id)
    expect(secret).toBeNull()
    expect(await clientSecretMatches(db, id, null)).toBe(true)
    expect(await getClient(db, id)).toMatchObject({ name: 'Claude', redirectUris: [redirect] })

    const input = {
      clientId: id,
      orgId: org,
      userId: user,
      redirectUri: 'http://127.0.0.1:51234/callback',
      codeChallenge: challenge,
      scopes: TOKEN_PRESETS.setup,
    }
    // A wrong verifier spends the code too: the next try fails.
    const spoiled = await createCode(db, input)
    expect(
      await redeemCode(db, {
        code: spoiled,
        clientId: id,
        redirectUri: input.redirectUri,
        verifier: 'w'.repeat(50),
      }),
    ).toBeNull()
    expect(
      await redeemCode(db, {
        code: spoiled,
        clientId: id,
        redirectUri: input.redirectUri,
        verifier,
      }),
    ).toBeNull()

    const code = await createCode(db, input)
    // Another address or app gets nothing.
    expect(await redeemCode(db, { code, clientId: id, redirectUri: redirect, verifier })).toBeNull()
    const code2 = await createCode(db, input)
    const tokens = await redeemCode(db, {
      code: code2,
      clientId: id,
      redirectUri: input.redirectUri,
      verifier,
    })
    expect(tokens?.expiresIn).toBe(3600)
    expect(await findApiToken(db, tokens?.accessToken ?? '')).toMatchObject({
      orgId: org,
      scopes: { levels: { products: 'write', logs: 'read' } },
    })
    expect(
      await redeemCode(db, { code: code2, clientId: id, redirectUri: input.redirectUri, verifier }),
    ).toBeNull()

    const [row] = await listApiTokens(db, org)
    expect(row).toMatchObject({ name: 'Claude', client_id: id })

    // Refreshing swaps both tokens; the old ones stop.
    expect(
      await refreshTokens(db, { refreshToken: tokens?.refreshToken ?? '', clientId: 'other' }),
    ).toBeNull()
    const next = await refreshTokens(db, { refreshToken: tokens?.refreshToken ?? '', clientId: id })
    expect(next).not.toBeNull()
    expect(await findApiToken(db, tokens?.accessToken ?? '')).toBeNull()
    expect(await findApiToken(db, next?.accessToken ?? '')).toMatchObject({ orgId: org })
    expect(
      await refreshTokens(db, { refreshToken: tokens?.refreshToken ?? '', clientId: id }),
    ).toBeNull()

    // An access token past its hour stops; the refresh token still works until revoked.
    await db
      .updateTable('api_token')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('id', '=', row?.id ?? '')
      .execute()
    expect(await findApiToken(db, next?.accessToken ?? '')).toBeNull()
    const third = await refreshTokens(db, { refreshToken: next?.refreshToken ?? '', clientId: id })
    expect(third).not.toBeNull()

    await revokeApiToken(db, org, row?.id ?? '')
    expect(await findApiToken(db, third?.accessToken ?? '')).toBeNull()
    expect(
      await refreshTokens(db, { refreshToken: third?.refreshToken ?? '', clientId: id }),
    ).toBeNull()
  })

  it('checks the secret of an app that asked for one, and sweeps apps never approved', async () => {
    const { id, secret } = await registerClient(db, {
      name: 'Script',
      redirectUris: ['https://app.example.com/cb'],
      authMethod: 'client_secret_basic',
    })
    clients.push(id)
    expect(secret).toMatch(/^ocs_/)
    expect(await clientSecretMatches(db, id, secret)).toBe(true)
    expect(await clientSecretMatches(db, id, 'ocs_wrong')).toBe(false)
    expect(await clientSecretMatches(db, id, null)).toBe(false)

    await saveMetadataClient(db, {
      id: 'https://app.example.com/oauth.json',
      name: 'Example',
      redirectUris: ['https://app.example.com/cb'],
    })
    clients.push('https://app.example.com/oauth.json')
    expect(await getClient(db, 'https://app.example.com/oauth.json')).toMatchObject({
      fromMetadata: true,
      authMethod: 'none',
    })

    await sweepOauth(db, new Date(Date.now() + 2 * 86_400_000))
    expect(await getClient(db, id)).toBeNull()
  })
})
