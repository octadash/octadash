import {
  chatMember,
  chatStateOf,
  closeIncident,
  createChannel,
  createDb,
  createProject,
  deleteChatLink,
  getChannelById,
  listChatLinks,
  listIncidentEvents,
  notificationIncidents,
  openChatMessages,
  openIncident,
  openIncidentIds,
  recordNotification,
  saveChatLink,
  setChatState,
  takeIncidents,
} from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000c1'
const other = '00000000-0000-4000-8000-0000000000c2'
const REF = '00000000-0000-7000-8000-0000000000c9'

describe.skipIf(!url)('chat links (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let ana = ''
  let channelId = ''
  let incidentId = ''
  const clean = async () => {
    const orgs = [org, other]
    await pool.query('delete from auth_member where "organizationId" = any($1)', [orgs])
    await pool.query("delete from auth_user where email like '%@chat-links.test'")
    await pool.query('delete from auth_organization where id = any($1)', [orgs])
    await db.deleteFrom('chat_link').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('notification').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('channel').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('project').where('org_id', 'in', orgs).execute()
    await db.deleteFrom('alert_rule').where('org_id', 'in', orgs).execute()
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
    const { rows } = await pool.query<{ id: string }>(
      `insert into auth_user (name, email, "emailVerified", "createdAt", "updatedAt")
      values ('Ana', 'ana@chat-links.test', false, now(), now()) returning id`,
    )
    ana = rows[0]?.id as string
    await pool.query(
      `insert into auth_member ("organizationId", "userId", role, "createdAt") values ($1, $2, 'member', now())`,
      [org, ana],
    )
    const channel = await createChannel(db, org, {
      integration: 'slack',
      name: 'Slack',
      locale: 'en',
      config: {},
      secrets: {},
      enabled: true,
    })
    channelId = channel.id
    const project = await createProject(db, org, { name: 'Chat' })
    const incident = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      kind: 'monitor_down',
      dedupeKey: `chat-links:${project.id}`,
      data: { name: 'Site' },
      at: new Date(),
    })
    incidentId = incident?.id as string
    await recordNotification(db, {
      id: REF,
      orgId: org,
      channelId,
      incidentIds: [incidentId],
      event: 'open',
      ok: true,
    })
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('finds the emergencies of a message only through the channel that sent it', async () => {
    expect((await getChannelById(db, channelId))?.org_id).toBe(org)
    expect(await notificationIncidents(db, channelId, REF)).toEqual({
      orgId: org,
      incidentIds: [incidentId],
    })
    const elsewhere = await createChannel(db, other, {
      integration: 'slack',
      name: 'Other',
      locale: 'en',
      config: {},
      secrets: {},
      enabled: true,
    })
    expect(await notificationIncidents(db, elsewhere.id, REF)).toBeNull()
    expect(await openIncidentIds(db, org, [incidentId])).toEqual([incidentId])
    expect(await openIncidentIds(db, other, [incidentId])).toEqual([])
    expect(await openIncidentIds(db, org, [incidentId], [])).toEqual([])
    expect(await openIncidentIds(db, org, [incidentId], [elsewhere.id])).toEqual([])
  })

  it('links a chat person to a member, and forgets them once they leave', async () => {
    expect(await chatMember(db, org, 'slack', 'T1:U1')).toBeUndefined()
    await saveChatLink(db, {
      orgId: org,
      integration: 'slack',
      externalId: 'T1:U1',
      name: 'ana',
      userId: ana,
    })
    await saveChatLink(db, {
      orgId: org,
      integration: 'slack',
      externalId: 'T1:U1',
      name: 'ana.l',
      userId: ana,
    })
    expect(await chatMember(db, org, 'slack', 'T1:U1')).toEqual({
      user_id: ana,
      role: 'member',
      name: 'Ana',
    })
    expect(await chatMember(db, other, 'slack', 'T1:U1')).toBeUndefined()
    const links = await listChatLinks(db, org, ana)
    expect(links.map((l) => l.external_name)).toEqual(['ana.l'])

    await pool.query('delete from auth_member where "organizationId" = $1 and "userId" = $2', [
      org,
      ana,
    ])
    expect(await chatMember(db, org, 'slack', 'T1:U1')).toBeUndefined()
    await pool.query(
      `insert into auth_member ("organizationId", "userId", role, "createdAt") values ($1, $2, 'member', now())`,
      [org, ana],
    )
    await deleteChatLink(db, org, ana, links[0]?.id as string)
    expect(await listChatLinks(db, org, ana)).toEqual([])
  })

  it('records where a press came from on the emergency', async () => {
    const taken = await takeIncidents(db, org, [incidentId], ana, new Date(), 'Slack')
    expect(taken).toEqual([incidentId])
    const events = await listIncidentEvents(db, org, incidentId)
    expect(events.at(-1)).toMatchObject({ kind: 'took', body: 'Slack', user_name: 'Ana' })
  })

  it('follows a chat message: who took it, then who closed it, then nothing more', async () => {
    const id = '00000000-0000-7000-8000-0000000000ca'
    await recordNotification(db, {
      id,
      orgId: org,
      channelId,
      incidentIds: [incidentId],
      event: 'open',
      ok: true,
      chat: { ref: 'C1:42', message: { title: 'Site is down' } },
    })
    const open = await openChatMessages(db, new Date(Date.now() - 60_000))
    const row = open.find((r) => r.id === id)
    expect(row).toMatchObject({ chat_ref: 'C1:42', chat_state: 'took:', integration: 'slack' })
    expect(row?.chat_message).toEqual({ title: 'Site is down' })

    // Ana took it in the test above.
    const taken = await chatStateOf(db, [incidentId])
    expect(taken).toEqual({ key: 'took:Ana', takers: ['Ana'], over: false, closedBy: null })
    await setChatState(db, id, taken)

    await closeIncident(db, org, incidentId, ana, 'done', new Date())
    const closed = await chatStateOf(db, [incidentId])
    expect(closed).toMatchObject({ key: 'over:Ana', over: true, closedBy: 'Ana' })
    await setChatState(db, id, closed)
    const after = await openChatMessages(db, new Date(Date.now() - 60_000))
    expect(after.some((r) => r.id === id)).toBe(false)
  })
})
