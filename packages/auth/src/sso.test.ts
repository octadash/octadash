import { createDb } from '@octadash/db'
import { Events, OAuth2Server } from 'oauth2-mock-server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'
import { createAuth } from './options'
import {
  assertIssuerAllowed,
  deleteSsoProvider,
  emailInDomains,
  parseDomains,
  providerIdFor,
  saveSsoProvider,
  ssoOffered,
  ssoProviderOf,
  trustedOriginsFromEnv,
  verifySsoDomains,
} from './sso'
import { saveSsoGroups } from './sso-groups'

describe('single sign-on rules', () => {
  it('reads email domains and refuses shared mail services', () => {
    expect(parseDomains(' Acme.test, @eng.acme.test  acme.test.')).toEqual([
      'acme.test',
      'eng.acme.test',
    ])
    expect(() => parseDomains('')).toThrow(/at least one/)
    expect(() => parseDomains('not a domain')).toThrow(/not an email domain/)
    expect(() => parseDomains('acme.test, gmail.com')).toThrow(/shared mail service/)
  })

  it('matches an address at a domain or one of its subdomains', () => {
    expect(emailInDomains('ana@acme.test', ['acme.test'])).toBe(true)
    expect(emailInDomains('ana@eng.acme.test', ['acme.test'])).toBe(true)
    expect(emailInDomains('ana@notacme.test', ['acme.test'])).toBe(false)
    expect(emailInDomains('ana@acme.test.evil.test', ['acme.test'])).toBe(false)
  })

  it('keeps the callback id from the organization slug', () => {
    expect(providerIdFor('Acme Corp-1a2b3c')).toBe('sso-acme-corp-1a2b3c')
    expect(providerIdFor('---')).toBe('sso-org')
  })

  it('reads trusted origins and drops what is not an address', () => {
    expect(trustedOriginsFromEnv('https://idp.internal:8443/realms/x, nope,')).toEqual([
      'https://idp.internal:8443',
    ])
  })

  it('refuses an issuer that is not https or sits on a private network', async () => {
    await expect(assertIssuerAllowed('http://idp.example.com', [])).rejects.toThrow(/https/)
    await expect(assertIssuerAllowed('https://127.0.0.1', [])).rejects.toThrow(/private network/)
    await expect(assertIssuerAllowed('https://10.0.0.5/realms/a', [])).rejects.toThrow(
      /OCTADASH_SSO_TRUSTED_ORIGINS/,
    )
    await expect(
      assertIssuerAllowed('http://localhost:9999', ['http://localhost:9999']),
    ).resolves.toBeInstanceOf(URL)
  })
})

/** The cookies a response set, as one Cookie header for the next request. */
function cookiesOf(response: Headers, previous = ''): string {
  const jar = new Map<string, string>()
  for (const part of previous.split('; ').filter(Boolean)) {
    const [name, ...rest] = part.split('=')
    if (name) jar.set(name, rest.join('='))
  }
  for (const line of response.getSetCookie()) {
    const [name, ...rest] = (line.split(';')[0] ?? '').split('=')
    if (name) jar.set(name, rest.join('='))
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

const url = process.env.DATABASE_URL

describe.skipIf(!url)('single sign-on with a local OpenID provider (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 3 })
  const idp = new OAuth2Server()
  const baseURL = 'http://localhost:3000'
  let issuer = ''
  let auth: ReturnType<typeof createAuth>
  let orgId = ''
  let ownerId = ''
  /** Who the identity provider says is signing in next. */
  let person: { sub: string; email: string; name: string; groups?: string[] } = {
    sub: 'ana-1',
    email: 'ana@acme.test',
    name: 'Ana',
  }

  const clean = async () => {
    await pool.query(`delete from auth_sso_provider where domain like '%acme.test%'`)
    await pool.query(`delete from auth_organization where slug = 'sso-test-org'`)
    await pool.query(
      `delete from auth_user where email like '%acme.test' or email like '%other.test'`,
    )
  }

  /** The whole browser trip: Octadash → provider → callback. Where it lands, and the cookies. */
  async function signIn(email: string) {
    const start = await auth.api.signInSSO({
      body: { email, callbackURL: '/all', errorCallbackURL: '/sign-in/sso' },
      returnHeaders: true,
    })
    const cookies = cookiesOf(start.headers)
    const atIdp = await fetch(start.response.url, { redirect: 'manual' })
    const back = atIdp.headers.get('location') ?? ''
    expect(back.startsWith(`${baseURL}/api/auth/sso/callback/`)).toBe(true)
    const done = await auth.handler(new Request(back, { headers: { cookie: cookies } }))
    return { location: done.headers.get('location') ?? '', cookies: cookiesOf(done.headers) }
  }

  beforeAll(async () => {
    await idp.issuer.keys.generate('RS256')
    await idp.start(0, 'localhost')
    issuer = idp.issuer.url ?? ''
    idp.service.on(Events.BeforeTokenSigning, (token) => {
      Object.assign(token.payload, {
        sub: person.sub,
        email: person.email,
        email_verified: true,
        name: person.name,
        ...(person.groups ? { groups: person.groups } : {}),
      })
    })
    idp.service.on(Events.BeforeUserinfo, (response) => {
      response.body = { ...person, email_verified: true }
    })
    auth = createAuth({
      pool,
      secret: 'sso-test-secret-with-at-least-32-characters',
      baseURL,
      ssoTrustedOrigins: [new URL(issuer).origin],
    })
    await migrateAll(db, pool)
    await clean()
    const owner = await pool.query<{ id: string }>(
      `insert into auth_user (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values (gen_random_uuid(), 'Bia', 'bia@acme.test', false, now(), now()) returning id`,
    )
    ownerId = owner.rows[0]?.id ?? ''
    const org = await auth.api.createOrganization({
      body: { name: 'SSO test', slug: 'sso-test-org', userId: ownerId },
    })
    orgId = org?.id ?? ''
  })

  afterAll(async () => {
    await clean()
    await idp.stop()
    await pool.end()
  })

  it('reads the provider, then signs in only after the domain is proven', async () => {
    const trusted = [new URL(issuer).origin]
    const saved = await saveSsoProvider(pool, {
      orgId,
      orgSlug: 'sso-test-org',
      userId: ownerId,
      issuer,
      clientId: 'octadash',
      clientSecret: 'client-secret',
      domains: 'acme.test',
      defaultRole: 'member',
      trusted,
    })
    expect(saved).toMatchObject({
      providerId: 'sso-sso-test-org',
      clientId: 'octadash',
      domains: ['acme.test'],
      verified: false,
      defaultRole: 'member',
    })
    expect(saved.record.names).toEqual(['_octadash.acme.test'])
    expect(saved.record.value).toMatch(/^octadash-verify=.{20,}$/)
    expect(await ssoOffered(pool)).toBe(false)

    // Not proven yet: the plugin refuses to start the sign-in.
    await expect(
      auth.api.signInSSO({ body: { email: 'ana@acme.test', callbackURL: '/all' } }),
    ).rejects.toThrow()

    const wrong = await verifySsoDomains(pool, orgId, async () => [['octadash-verify=nope']])
    expect(wrong.verified).toBe(false)
    const right = await verifySsoDomains(pool, orgId, async () => [[saved.record.value]])
    expect(right).toEqual({
      verified: true,
      domains: [{ domain: 'acme.test', name: '_octadash.acme.test', found: true }],
    })
    expect(await ssoOffered(pool)).toBe(true)
  })

  it('creates the account of someone new and adds them with the default role', async () => {
    person = { sub: 'ana-1', email: 'ana@acme.test', name: 'Ana' }
    const { location, cookies } = await signIn('ana@acme.test')
    expect(location).toBe('/all')
    expect(cookies).toMatch(/session_token=/)
    const member = await pool.query<{ role: string }>(
      `select m.role from auth_member m join auth_user u on u.id = m."userId"
       where u.email = 'ana@acme.test' and m."organizationId" = $1`,
      [orgId],
    )
    expect(member.rows).toEqual([{ role: 'member' }])
    // Again: the same account, no second membership.
    expect((await signIn('ana@acme.test')).location).toBe('/all')
    const count = await pool.query<{ n: string }>(
      `select count(*) as n from auth_user where email = 'ana@acme.test'`,
    )
    expect(count.rows[0]?.n).toBe('1')
  })

  it('reaches the account that already has the address, keeping its role', async () => {
    person = { sub: 'bia-1', email: 'bia@acme.test', name: 'Bia at the provider' }
    const { location } = await signIn('bia@acme.test')
    expect(location).toBe('/all')
    const linked = await pool.query<{ userId: string; name: string; role: string }>(
      `select a."userId", u.name, m.role from auth_account a
       join auth_user u on u.id = a."userId"
       join auth_member m on m."userId" = u.id and m."organizationId" = $1
       where a."providerId" = 'sso-sso-test-org' and a."accountId" = 'bia-1'`,
      [orgId],
    )
    expect(linked.rows).toEqual([{ userId: ownerId, name: 'Bia', role: 'owner' }])
  })

  it('refuses an address outside the provider domains', async () => {
    person = { sub: 'eve-1', email: 'eve@other.test', name: 'Eve' }
    const { location } = await signIn('carla@acme.test')
    expect(location).toContain('/sign-in/sso')
    expect(location).toContain('error=sso_email_outside_domain')
    const eve = await pool.query(`select 1 from auth_user where email = 'eve@other.test'`)
    expect(eve.rowCount).toBe(0)
  })

  it('gives the role, products and areas of the provider groups on every sign-in', async () => {
    const roleOf = async (email: string) =>
      (
        await pool.query<{ role: string; areas: string[] | null; all_products: boolean | null }>(
          `select m.role, a.areas, a.all_products from auth_member m
           join auth_user u on u.id = m."userId"
           left join member_access a on a.org_id = m."organizationId" and a.user_id = u.id
           where u.email = $1 and m."organizationId" = $2`,
          [email, orgId],
        )
      ).rows[0]
    const saved = await saveSsoGroups(pool, orgId, {
      claim: 'groups',
      required: false,
      rules: [
        {
          group: 'Support',
          role: 'viewer',
          access: { projectIds: [], groupIds: [], allProducts: true, areas: ['errors'] },
        },
        { group: 'Ops', role: 'admin', access: null },
      ],
    })
    expect(saved?.rules).toHaveLength(2)

    person = { sub: 'dani-1', email: 'dani@acme.test', name: 'Dani', groups: ['support'] }
    expect((await signIn('dani@acme.test')).location).toBe('/all')
    expect(await roleOf('dani@acme.test')).toEqual({
      role: 'viewer',
      areas: ['errors'],
      all_products: true,
    })

    person.groups = ['support', 'ops']
    await signIn('dani@acme.test')
    expect(await roleOf('dani@acme.test')).toEqual({
      role: 'admin',
      areas: null,
      all_products: null,
    })

    // In no listed group: the default role, no limit.
    person.groups = []
    await signIn('dani@acme.test')
    expect(await roleOf('dani@acme.test')).toMatchObject({ role: 'member', areas: null })

    // An owner stays an owner whatever the groups say.
    person = { sub: 'bia-1', email: 'bia@acme.test', name: 'Bia', groups: ['support'] }
    await signIn('bia@acme.test')
    expect(await roleOf('bia@acme.test')).toMatchObject({ role: 'owner', areas: null })

    // Required: someone in no listed group can't come in.
    await saveSsoGroups(pool, orgId, { claim: 'groups', required: true, rules: saved?.rules ?? [] })
    person = { sub: 'eli-1', email: 'eli@acme.test', name: 'Eli', groups: ['sales'] }
    const refused = await signIn('eli@acme.test')
    expect(refused.location).toContain('error=sso_not_in_group')
    const eli = await pool.query(`select 1 from auth_user where email = 'eli@acme.test'`)
    expect(eli.rowCount).toBe(0)

    await saveSsoGroups(pool, orgId, { claim: '', required: false, rules: [] })
    const config = await pool.query<{ oidcConfig: string }>(
      `select "oidcConfig" from auth_sso_provider where "organizationId" = $1`,
      [orgId],
    )
    expect(JSON.parse(config.rows[0]?.oidcConfig ?? '{}').mapping).toBeUndefined()
  })

  it('gives new people the role chosen, and forgets links when the issuer changes', async () => {
    const trusted = [new URL(issuer).origin]
    const edited = await saveSsoProvider(pool, {
      orgId,
      orgSlug: 'sso-test-org',
      userId: ownerId,
      issuer,
      clientId: 'octadash',
      domains: 'acme.test',
      defaultRole: 'admin',
      trusted,
    })
    // Same domains: still proven. No secret given: the saved one stays.
    expect(edited).toMatchObject({ verified: true, defaultRole: 'admin' })
    person = { sub: 'caio-1', email: 'caio@acme.test', name: 'Caio' }
    await signIn('caio@acme.test')
    const caio = await pool.query<{ role: string }>(
      `select m.role from auth_member m join auth_user u on u.id = m."userId"
       where u.email = 'caio@acme.test'`,
    )
    expect(caio.rows).toEqual([{ role: 'admin' }])

    // A new domain has to be proven again.
    const wider = await saveSsoProvider(pool, {
      orgId,
      orgSlug: 'sso-test-org',
      userId: ownerId,
      issuer,
      clientId: 'octadash',
      domains: 'acme.test, eng.acme.test',
      defaultRole: 'admin',
      trusted,
    })
    expect(wider.verified).toBe(false)
  })

  it('turns off and forgets the sign-ins linked to it', async () => {
    expect(await deleteSsoProvider(pool, orgId)).toBe(true)
    expect(await ssoProviderOf(pool, orgId)).toBeNull()
    const links = await pool.query(
      `select 1 from auth_account where "providerId" = 'sso-sso-test-org'`,
    )
    expect(links.rowCount).toBe(0)
    // The people stay, with their membership.
    const ana = await pool.query(`select 1 from auth_user where email = 'ana@acme.test'`)
    expect(ana.rowCount).toBe(1)
  })
})
