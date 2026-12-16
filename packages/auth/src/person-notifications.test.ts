import {
  createChannel,
  createDb,
  createProject,
  findEmailChannel,
  getPersonSettings,
  listChannels,
  listSummaryOrganizations,
  PERSON_DEFAULTS,
  personTargets,
  savePersonSettings,
} from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-00000000a7e1'
const other = '00000000-0000-4000-8000-00000000a7e2'

describe.skipIf(!url)('notifications per person (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const users: Record<'ana' | 'bruno', string> = { ana: '', bruno: '' }
  const clean = async () => {
    const orgs = [org, other]
    await pool.query('delete from auth_member where "organizationId" = any($1)', [orgs])
    await pool.query("delete from auth_user where email like '%@person.test'")
    await pool.query('delete from auth_organization where id = any($1)', [orgs])
    await db.deleteFrom('person_notification').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('channel').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('project').where('org_id', 'in', orgs).execute()
  }

  beforeAll(async () => {
    await migrateAll(db, pool)
    await clean()
    for (const id of [org, other]) {
      await pool.query(
        'insert into auth_organization (id, name, slug, "createdAt") values ($1, $2, $3, now())',
        [id, id, id],
      )
    }
    for (const name of ['ana', 'bruno'] as const) {
      const { rows } = await pool.query<{ id: string }>(
        `insert into auth_user (name, email, "emailVerified", "createdAt", "updatedAt")
        values ($1, $2, false, now(), now()) returning id`,
        [name === 'ana' ? 'Ana' : 'Bruno', `${name}@person.test`],
      )
      users[name] = rows[0]?.id as string
      await pool.query(
        'insert into auth_member ("organizationId", "userId", role, "createdAt") values ($1, $2, $3, now())',
        [org, users[name], name === 'ana' ? 'owner' : 'member'],
      )
    }
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('keeps own channels apart from the team, and reaches each person as they chose', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const blog = await createProject(db, org, { name: 'Blog' })
    const foreign = await createProject(db, other, { name: 'Elsewhere' })
    const team = await createChannel(db, org, {
      integration: 'resend',
      name: 'Team e-mail',
      config: { from: 'alerts@example.com', to: 'team@example.com' },
      secrets: {},
      locale: 'en',
      enabled: true,
    })
    const anaChat = await createChannel(db, org, {
      userId: users.ana,
      integration: 'telegram',
      name: 'Ana phone',
      config: { chatId: '1' },
      secrets: {},
      locale: 'pt-BR',
      enabled: true,
    })
    const brunoHook = await createChannel(db, org, {
      userId: users.bruno,
      integration: 'webhook',
      name: 'Bruno hook',
      config: { url: 'https://hooks.example/b' },
      secrets: {},
      locale: 'en',
      enabled: true,
    })

    // The team's lists never show someone's own channel.
    expect((await listChannels(db, org)).map((c) => c.id)).toEqual([team.id])
    expect((await findEmailChannel(db, org))?.id).toBe(team.id)

    // Nothing chosen: mentions and on-call calls by e-mail, the rest to the team only.
    expect(await getPersonSettings(db, org, users.ana)).toEqual({
      projectIds: null,
      routes: PERSON_DEFAULTS,
    })
    expect(await personTargets(db, [org], 'emergency')).toEqual([])
    const mentioned = await personTargets(db, [org], 'mention', [users.bruno])
    expect(mentioned.map((p) => [p.name, p.email, p.channels.length])).toEqual([
      ['Bruno', 'bruno@person.test', 0],
    ])

    // Ana: emergencies on her phone and e-mail, for the shop only. Someone
    // else's channel and a product of another organization are dropped.
    await savePersonSettings(db, org, users.ana, {
      projectIds: [shop.id, foreign.id],
      routes: { ...PERSON_DEFAULTS, emergency: ['email', anaChat.id, brunoHook.id] },
    })
    expect(await getPersonSettings(db, org, users.ana)).toEqual({
      projectIds: [shop.id],
      routes: { ...PERSON_DEFAULTS, emergency: ['email', anaChat.id] },
    })
    const reached = await personTargets(db, [org], 'emergency')
    expect(reached).toHaveLength(1)
    expect(reached[0]).toMatchObject({
      userId: users.ana,
      email: 'ana@person.test',
      projectIds: [shop.id],
    })
    expect(reached[0]?.channels.map((c) => c.id)).toEqual([anaChat.id])
    expect(blog.id).not.toBe(shop.id)

    // Bruno wants the summary on his hook: the organization's summary runs
    // for him even with the team's turned off.
    await savePersonSettings(db, org, users.bruno, {
      projectIds: null,
      routes: { ...PERSON_DEFAULTS, summary: [brunoHook.id] },
    })
    await pool.query(
      `insert into organization_settings (org_id, summary_enabled) values ($1, false)
       on conflict (org_id) do update set summary_enabled = false`,
      [org],
    )
    expect((await listSummaryOrganizations(db)).find((o) => o.orgId === org)?.enabled).toBe(false)

    // Someone who left is never reached.
    await pool.query('delete from auth_member where "userId" = $1', [users.bruno])
    expect(await personTargets(db, [org], 'summary')).toEqual([])
  })
})
