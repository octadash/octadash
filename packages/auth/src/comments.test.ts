import {
  addIncidentNote,
  addIssueComment,
  createDb,
  createProject,
  deleteIssueComment,
  listIncidentEvents,
  listIssueComments,
  openIncident,
  resolveMentions,
} from '@octadash/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-00000000c0e1'
const issueId = '00000000-0000-4000-8000-00000000c0f1'

describe.skipIf(!url)('comments and mentions (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const users: Record<'ana' | 'bruno' | 'carla', string> = { ana: '', bruno: '', carla: '' }
  const clean = async () => {
    await pool.query('delete from auth_member where "organizationId" = $1', [org])
    await pool.query("delete from auth_user where email like '%@comments.test'")
    await pool.query('delete from auth_organization where id = $1', [org])
    await db.deleteFrom('issue_comment').where('org_id', '=', org).execute()
    await db.deleteFrom('incident').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateAll(db, pool)
    await clean()
    await pool.query(
      'insert into auth_organization (id, name, slug, "createdAt") values ($1, $2, $3, now())',
      [org, org, org],
    )
    for (const [key, name] of [
      ['ana', 'Ana Souza'],
      ['bruno', 'Bruno Lima'],
      ['carla', 'Carla'],
    ] as const) {
      const { rows } = await pool.query<{ id: string }>(
        `insert into auth_user (name, email, "emailVerified", "createdAt", "updatedAt")
        values ($1, $2, false, now(), now()) returning id`,
        [name, `${key}.x@comments.test`],
      )
      users[key] = rows[0]?.id as string
      await pool.query(
        'insert into auth_member ("organizationId", "userId", role, "createdAt") values ($1, $2, $3, now())',
        [org, users[key], 'member'],
      )
    }
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('finds who a comment mentions, by pick or by @name, never the author', async () => {
    const found = await resolveMentions(
      db,
      org,
      users.ana,
      [users.carla, '00000000-0000-4000-8000-000000000000'],
      'Can @bruno look? cc @AnaSouza and @nobody.',
    )
    expect(found.map((m) => m.name).sort()).toEqual(['Bruno Lima', 'Carla'])
    expect((await resolveMentions(db, org, null, [], 'ping @ana.x')).map((m) => m.name)).toEqual([
      'Ana Souza',
    ])
  })

  it('keeps comments on an issue, and notes with mentions on an emergency', async () => {
    const project = await createProject(db, org, { name: 'Shop' })
    const at = new Date('2026-12-16T10:00:00Z')
    await db
      .insertInto('error_issue')
      .values({
        id: issueId,
        org_id: org,
        project_id: project.id,
        fingerprint: 'f',
        type: 'TypeError',
        value: 'x is undefined',
        culprit: 'cart.js',
        platform: 'javascript',
        level: 'error',
        handled: false,
        first_seen: at,
        last_seen: at,
        first_release: '',
        last_release: '',
      } as never)
      .execute()
    expect(
      await addIssueComment(db, {
        orgId: '00000000-0000-4000-8000-00000000c0e2',
        issueId,
        authorId: users.ana,
        body: 'elsewhere',
        mentions: [],
      }),
    ).toBeNull()
    const first = await addIssueComment(db, {
      orgId: org,
      issueId,
      authorId: users.ana,
      body: 'Looks like the cart. @bruno',
      mentions: [users.bruno],
    })
    if (!first) throw new Error('not added')
    const comments = await listIssueComments(db, org, issueId)
    expect(comments.map((c) => [c.authorName, c.body, c.mentions.map((m) => m.name)])).toEqual([
      ['Ana Souza', 'Looks like the cart. @bruno', ['Bruno Lima']],
    ])
    // Only the author (or a manager) deletes it.
    expect(await deleteIssueComment(db, org, first.id, users.bruno, false)).toBeNull()
    expect((await deleteIssueComment(db, org, first.id, users.ana, false))?.id).toBe(first.id)
    expect(await listIssueComments(db, org, issueId)).toEqual([])

    const incident = await openIncident(db, {
      orgId: org,
      projectId: project.id,
      kind: 'monitor_down',
      dedupeKey: 'monitor:c:down',
      data: { name: 'Shop API' },
      at,
    })
    if (!incident) throw new Error('not opened')
    expect(
      await addIncidentNote(db, org, incident.id, users.ana, 'Restarting it', at, [users.carla]),
    ).toBe(true)
    const [note] = await listIncidentEvents(db, org, incident.id)
    expect(note).toMatchObject({ kind: 'note', body: 'Restarting it', mentions: [users.carla] })
  })
})
