import { createDb, makeScimToken, stopScimToken } from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'
import { createAuth } from './options'
import { saveSsoGroups } from './sso-groups'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('SCIM from the company directory (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 3 })
  const baseURL = 'http://localhost:3000'
  let auth: ReturnType<typeof createAuth>
  let orgId = ''
  let ownerId = ''
  let token = ''

  const scim = (method: string, path: string, body?: unknown, bearer = token) =>
    auth.handler(
      new Request(`${baseURL}/api/auth/scim/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(body ? { 'content-type': 'application/scim+json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )

  const clean = async () => {
    await pool.query(`delete from auth_sso_provider where domain like '%scim.test%'`)
    const orgs = await pool.query<{ id: string }>(
      `select id from auth_organization where slug = 'scim-test-org'`,
    )
    for (const o of orgs.rows) {
      for (const table of [
        'auth_scim_projection_grant',
        'auth_scim_group_member',
        'auth_scim_group',
        'auth_scim_user',
        'auth_scim_identity_tombstone',
        'auth_scim_connection_binding',
      ]) {
        await pool.query(`delete from ${table} where "connectionId" = $1`, [`octadash-${o.id}`])
      }
      await pool.query(`delete from scim_token where org_id = $1`, [o.id])
      await pool.query(`delete from member_access where org_id = $1`, [o.id])
    }
    await pool.query(`delete from auth_organization where slug = 'scim-test-org'`)
    await pool.query(
      `delete from auth_scim_subject where "userId" in (select id from auth_user where email like '%scim.test')`,
    )
    await pool.query(`delete from auth_user where email like '%scim.test'`)
  }

  const memberOf = async (email: string) =>
    (
      await pool.query<{ role: string; areas: string[] | null }>(
        `select m.role, a.areas from auth_member m
         join auth_user u on u.id = m."userId"
         left join member_access a on a.org_id = m."organizationId" and a.user_id = u.id
         where u.email = $1 and m."organizationId" = $2`,
        [email, orgId],
      )
    ).rows[0] ?? null

  beforeAll(async () => {
    auth = createAuth({
      pool,
      secret: 'scim-test-secret-with-at-least-32-characters',
      baseURL,
      ssoTrustedOrigins: ['http://localhost:1'],
    })
    await migrateAll(db, pool)
    await clean()
    const owner = await pool.query<{ id: string }>(
      `insert into auth_user (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values (gen_random_uuid(), 'Olga', 'olga@scim.test', true, now(), now()) returning id`,
    )
    ownerId = owner.rows[0]?.id ?? ''
    const org = await auth.api.createOrganization({
      body: { name: 'SCIM test', slug: 'scim-test-org', userId: ownerId },
    })
    orgId = org?.id ?? ''
    // A provider row with a proven domain, without reaching any issuer.
    await pool.query(
      `insert into auth_sso_provider (id, issuer, "oidcConfig", "userId", "providerId", "organizationId",
         domain, "domainVerified", "defaultRole", "domainToken")
       values (gen_random_uuid(), 'https://idp.scim.test', '{}', $1, 'sso-scim-test-org', $2,
         'scim.test', true, 'viewer', 'x')`,
      [ownerId, orgId],
    )
    await saveSsoGroups(pool, orgId, {
      claim: '',
      required: false,
      rules: [
        {
          group: 'Engineering',
          role: 'member',
          access: { projectIds: [], groupIds: [], allProducts: true, areas: ['errors', 'logs'] },
        },
      ],
    })
    token = (await makeScimToken(db, orgId, ownerId)).token
  })

  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('refuses a request without the organization token', async () => {
    expect((await scim('GET', '/Users', undefined, 'octa_scim_nope')).status).toBe(401)
  })

  it('adds a person with the default role, and refuses addresses outside the domains', async () => {
    const created = await scim('POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'rui@scim.test',
      externalId: 'rui-1',
      name: { givenName: 'Rui', familyName: 'Lima' },
      emails: [{ value: 'rui@scim.test', primary: true }],
      active: true,
    })
    expect(created.status).toBe(201)
    expect(await memberOf('rui@scim.test')).toEqual({ role: 'viewer', areas: null })

    const outside = await scim('POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'eve@elsewhere.test',
      emails: [{ value: 'eve@elsewhere.test', primary: true }],
      active: true,
    })
    expect(outside.status).toBe(400)
  })

  it('gives the role and limit of the groups the directory puts them in', async () => {
    const list = (await (
      await scim('GET', '/Users?filter=userName%20eq%20%22rui%40scim.test%22')
    ).json()) as {
      Resources: { id: string }[]
    }
    const rui = list.Resources[0]?.id ?? ''
    const group = await scim('POST', '/Groups', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      displayName: 'Engineering',
      members: [{ value: rui }],
    })
    expect(group.status).toBe(201)
    expect(await memberOf('rui@scim.test')).toEqual({ role: 'member', areas: ['errors', 'logs'] })

    // Turned off in the directory: out of the organization, sessions gone.
    const off = await scim('PATCH', `/Users/${rui}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', value: { active: false } }],
    })
    expect(off.status).toBe(200)
    expect(await memberOf('rui@scim.test')).toBeNull()

    // Back on: back in, with the group's role.
    await scim('PATCH', `/Users/${rui}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', path: 'active', value: true }],
    })
    expect(await memberOf('rui@scim.test')).toEqual({ role: 'member', areas: ['errors', 'logs'] })

    expect((await scim('DELETE', `/Users/${rui}`)).status).toBe(204)
    expect(await memberOf('rui@scim.test')).toBeNull()
  })

  it('never touches an owner, and stops with the token', async () => {
    const created = await scim('POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'olga@scim.test',
      emails: [{ value: 'olga@scim.test', primary: true }],
      active: false,
    })
    expect(created.status).toBe(201)
    expect(await memberOf('olga@scim.test')).toMatchObject({ role: 'owner' })
    await stopScimToken(db, orgId)
    expect((await scim('GET', '/Users')).status).toBe(401)
  })
})
