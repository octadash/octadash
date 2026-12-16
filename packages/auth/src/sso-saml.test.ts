import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb } from '@octadash/db'
import * as samlify from 'samlify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'
import { createAuth } from './options'
import {
  readIdpMetadata,
  SAML_EMAIL_FORMAT,
  samlServiceProvider,
  saveSsoProvider,
  ssoProviderOf,
  verifySsoDomains,
} from './sso'

/** A key and a self-signed certificate for a test identity provider, made now. */
function testKeys(name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'octadash-saml-'))
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
        '-days',
        '30',
        '-subj',
        `/CN=${name}`,
      ],
      { stdio: 'ignore' },
    )
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

type RequestInfo = Parameters<samlify.IdentityProviderInstance['createLoginResponse']>[1]

const SSO_URL = 'https://idp.acme.test/saml/sso'

function identityProvider(keys: { key: string; cert: string }, entityID = 'https://idp.acme.test') {
  return samlify.IdentityProvider({
    entityID,
    signingCert: keys.cert,
    privateKey: keys.key,
    nameIDFormat: [SAML_EMAIL_FORMAT],
    singleSignOnService: [
      { Binding: samlify.Constants.namespace.binding.redirect, Location: SSO_URL },
    ],
  })
}

describe('SAML metadata', () => {
  const keys = testKeys('Octadash test IdP')

  it('reads the entity ID, the sign-in address and the certificate', () => {
    const xml = identityProvider(keys).getMetadata()
    const read = readIdpMetadata(xml)
    expect(read.entityId).toBe('https://idp.acme.test')
    expect(read.ssoUrl).toBe(SSO_URL)
    expect(read.certificates).toHaveLength(1)
  })

  it('refuses what is not usable metadata', () => {
    expect(() => readIdpMetadata('')).toThrow(/Give the SAML metadata/)
    expect(() => readIdpMetadata('<nope>')).toThrow()
    expect(() =>
      readIdpMetadata('<!DOCTYPE x [<!ENTITY a "b">]><EntityDescriptor entityID="x"/>'),
    ).toThrow(/DOCTYPE/)
    const noCert = identityProvider(keys)
      .getMetadata()
      .replace(/<(\w+:)?KeyDescriptor[\s\S]*?<\/(\w+:)?KeyDescriptor>/g, '')
    expect(() => readIdpMetadata(noCert)).toThrow(/signing certificate/)
  })

  it('names Octadash by its metadata address and posts back to the ACS', () => {
    expect(samlServiceProvider('https://panel.example.com/', 'sso-acme')).toEqual({
      entityId: 'https://panel.example.com/api/auth/sso/saml2/sp/metadata?providerId=sso-acme',
      metadataUrl: 'https://panel.example.com/api/auth/sso/saml2/sp/metadata?providerId=sso-acme',
      acsUrl: 'https://panel.example.com/api/auth/sso/saml2/sp/acs/sso-acme',
    })
  })
})

const url = process.env.DATABASE_URL

describe.skipIf(!url)('single sign-on with a local SAML provider (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 3 })
  const baseURL = 'http://localhost:3000'
  const providerId = 'sso-saml-test-org'
  const keys = testKeys('Octadash test IdP')
  const idp = identityProvider(keys)
  let auth: ReturnType<typeof createAuth>
  let orgId = ''
  let ownerId = ''

  const clean = async () => {
    await pool.query(`delete from auth_sso_provider where domain like '%samlco.test%'`)
    await pool.query(`delete from auth_organization where slug = 'saml-test-org'`)
    await pool.query(`delete from auth_user where email like '%samlco.test'`)
  }

  /** Octadash's side, as the identity provider reads it from the metadata address. */
  async function serviceProvider() {
    const response = await auth.handler(
      new Request(samlServiceProvider(baseURL, providerId).metadataUrl),
    )
    expect(response.status).toBe(200)
    return samlify.ServiceProvider({ metadata: await response.text() })
  }

  /** Octadash → provider (redirect) → ACS (post). Where the browser lands. */
  async function signIn(
    email: string,
    answer: { as?: string; by?: samlify.IdentityProviderInstance; unsolicited?: boolean } = {},
  ) {
    const start = await auth.api.signInSSO({
      body: { email, callbackURL: '/all', errorCallbackURL: '/sign-in/sso' },
    })
    const sent = new URL(start.url)
    expect(`${sent.origin}${sent.pathname}`).toBe(SSO_URL)
    const sp = await serviceProvider()
    const query = Object.fromEntries(sent.searchParams)
    const request = await idp.parseLoginRequest(sp, 'redirect', { query })
    const signer = answer.by ?? idp
    const response = (await signer.createLoginResponse(
      sp,
      // Unsolicited: an answer that names no request Octadash sent.
      (answer.unsolicited
        ? { ...request, extract: { ...request.extract, request: undefined } }
        : { ...request }) as RequestInfo,
      'post',
      { email: answer.as ?? email },
      { relayState: query.RelayState },
    )) as { context: string }
    const body = new URLSearchParams({ SAMLResponse: response.context })
    if (query.RelayState) body.set('RelayState', query.RelayState)
    const done = await auth.handler(
      new Request(samlServiceProvider(baseURL, providerId).acsUrl, {
        method: 'POST',
        // Posted by the browser from the provider's page: another origin.
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://idp.acme.test',
        },
        body,
      }),
    )
    return {
      location: done.headers.get('location') ?? '',
      cookies: done.headers.getSetCookie().join('; '),
    }
  }

  beforeAll(async () => {
    auth = createAuth({
      pool,
      secret: 'saml-test-secret-with-at-least-32-characters',
      baseURL,
    })
    await migrateAll(db, pool)
    await clean()
    const owner = await pool.query<{ id: string }>(
      `insert into auth_user (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values (gen_random_uuid(), 'Bia', 'bia@samlco.test', true, now(), now()) returning id`,
    )
    ownerId = owner.rows[0]?.id ?? ''
    const org = await auth.api.createOrganization({
      body: { name: 'SAML test', slug: 'saml-test-org', userId: ownerId },
    })
    orgId = org?.id ?? ''
  })

  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('reads the metadata, then signs in only after the domain is proven', async () => {
    const saved = await saveSsoProvider(pool, {
      protocol: 'saml',
      orgId,
      orgSlug: 'saml-test-org',
      userId: ownerId,
      baseURL,
      metadataXml: idp.getMetadata(),
      domains: 'samlco.test',
      defaultRole: 'viewer',
      trusted: [],
    })
    expect(saved).toMatchObject({
      providerId,
      protocol: 'saml',
      issuer: 'https://idp.acme.test',
      clientId: '',
      saml: { ssoUrl: SSO_URL, metadataUrl: null },
      verified: false,
    })
    expect(saved.saml?.certificateExpires).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    await expect(
      auth.api.signInSSO({ body: { email: 'ana@samlco.test', callbackURL: '/all' } }),
    ).rejects.toThrow()
    const proven = await verifySsoDomains(pool, orgId, async () => [[saved.record.value]])
    expect(proven.verified).toBe(true)
  })

  it('creates the account of someone new with the default role', async () => {
    const { location, cookies } = await signIn('ana@samlco.test')
    expect(location).toBe('/all')
    expect(cookies).toMatch(/session_token=/)
    const member = await pool.query<{ role: string }>(
      `select m.role from auth_member m join auth_user u on u.id = m."userId"
       where u.email = 'ana@samlco.test' and m."organizationId" = $1`,
      [orgId],
    )
    expect(member.rows).toEqual([{ role: 'viewer' }])
    // Again: same account.
    expect((await signIn('ana@samlco.test')).location).toBe('/all')
    const count = await pool.query<{ n: string }>(
      `select count(*) as n from auth_user where email = 'ana@samlco.test'`,
    )
    expect(count.rows[0]?.n).toBe('1')
  })

  it('reaches the account that already has the address, keeping its role', async () => {
    expect((await signIn('bia@samlco.test')).location).toBe('/all')
    const linked = await pool.query<{ role: string }>(
      `select m.role from auth_account a
       join auth_member m on m."userId" = a."userId" and m."organizationId" = $1
       where a."providerId" = $2 and a."userId" = $3`,
      [orgId, providerId, ownerId],
    )
    expect(linked.rows).toEqual([{ role: 'owner' }])
  })

  it('refuses an address outside the domains, another signer and an answer nobody asked for', async () => {
    const outside = await signIn('carla@samlco.test', { as: 'eve@other.test' })
    expect(outside.location).toContain('error=sso_email_outside_domain')

    const forged = identityProvider(testKeys('Someone else'))
    const wrongKey = await signIn('dani@samlco.test', { by: forged })
    expect(wrongKey.cookies).not.toMatch(/session_token=/)
    expect(wrongKey.location).toContain('error=saml_error')

    const unsolicited = await signIn('dani@samlco.test', { unsolicited: true })
    expect(unsolicited.cookies).not.toMatch(/session_token=/)
    expect(unsolicited.location).toContain('error=unsolicited_response')
    const dani = await pool.query(`select 1 from auth_user where email = 'dani@samlco.test'`)
    expect(dani.rowCount).toBe(0)
  })

  it('keeps the metadata on an edit and forgets links when the provider changes', async () => {
    const kept = await saveSsoProvider(pool, {
      protocol: 'saml',
      orgId,
      orgSlug: 'saml-test-org',
      userId: ownerId,
      baseURL,
      domains: 'samlco.test',
      defaultRole: 'member',
      trusted: [],
    })
    expect(kept).toMatchObject({ verified: true, issuer: 'https://idp.acme.test' })
    const links = async () =>
      (await pool.query(`select 1 from auth_account where "providerId" = $1`, [providerId]))
        .rowCount
    expect(await links()).toBeGreaterThan(0)

    const other = identityProvider(keys, 'https://other-idp.acme.test')
    const moved = await saveSsoProvider(pool, {
      protocol: 'saml',
      orgId,
      orgSlug: 'saml-test-org',
      userId: ownerId,
      baseURL,
      metadataXml: other.getMetadata(),
      domains: 'samlco.test',
      defaultRole: 'member',
      trusted: [],
    })
    expect(moved.issuer).toBe('https://other-idp.acme.test')
    expect(await links()).toBe(0)
    expect((await ssoProviderOf(pool, orgId))?.protocol).toBe('saml')
  })
})
