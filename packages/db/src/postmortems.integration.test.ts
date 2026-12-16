import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listExplanations, startExplanation } from './ai-explain'
import { createDb } from './client'
import { listResponseRows } from './incident-response'
import { migrateToLatest } from './migrate'
import {
  fillPostmortemBlanks,
  getPostmortem,
  postmortemStates,
  savePostmortem,
} from './postmortems'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000b0e01'
const incident = '00000000-0000-4000-8000-0000000b0e03'
const T0 = new Date('2026-12-10T10:00:00Z')

describe.skipIf(!url)('post-mortems (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let project = ''
  const clean = async () => {
    await db.deleteFrom('postmortem').where('org_id', '=', org).execute()
    await db.deleteFrom('incident_explanation').where('org_id', '=', org).execute()
    await db.deleteFrom('incident').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
    project = (await createProject(db, org, { name: 'Post-mortem Shop' })).id
    await db
      .insertInto('incident')
      .values({
        id: incident,
        org_id: org,
        project_id: project,
        monitor_id: null,
        parent_id: null,
        kind: 'monitor_down',
        level: 'emergency',
        dedupe_key: `test:${incident}`,
        data: JSON.stringify({ name: 'Checkout' }),
        channel_ids: null,
        started_at: T0,
        notify_after: T0,
        resolved_at: new Date(T0.getTime() + 20 * 60_000),
        acknowledged_at: null,
        acknowledged_by: null,
        notified_open_at: null,
        notified_resolve_at: null,
      })
      .execute()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('creates on the first save and refuses a save over someone else’s', async () => {
    expect(await getPostmortem(db, org, incident)).toBeNull()
    const first = await savePostmortem(db, {
      orgId: org,
      incidentId: incident,
      userId: 'u1',
      summary: '  The checkout returned 502 for 20 minutes. ',
      actions: [
        { text: 'Alert on the pool size', done: false },
        { text: '   ', done: true },
      ],
      since: null,
      at: new Date(T0.getTime() + 3_600_000),
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.postmortem).toMatchObject({
      status: 'draft',
      summary: 'The checkout returned 502 for 20 minutes.',
      actions: [{ text: 'Alert on the pool size', done: false }],
      createdBy: 'u1',
    })
    // A second "first save" means someone else created it meanwhile.
    expect(
      await savePostmortem(db, { orgId: org, incidentId: incident, userId: 'u2', since: null }),
    ).toEqual({ ok: false, reason: 'changed' })
    const stale = await savePostmortem(db, {
      orgId: org,
      incidentId: incident,
      userId: 'u2',
      cause: 'x',
      since: new Date(first.postmortem.updatedAt.getTime() - 1000),
    })
    expect(stale).toEqual({ ok: false, reason: 'changed' })
    const other = await savePostmortem(db, {
      orgId: '00000000-0000-4000-8000-0000000b0eff',
      incidentId: incident,
      userId: 'u2',
    })
    expect(other).toEqual({ ok: false, reason: 'notFound' })
  })

  it('keeps who reviewed it when done and clears it when reopened', async () => {
    const done = await savePostmortem(db, {
      orgId: org,
      incidentId: incident,
      userId: 'u2',
      status: 'done',
      at: new Date(T0.getTime() + 7_200_000),
    })
    expect(done.ok && done.postmortem).toMatchObject({
      status: 'done',
      reviewedBy: 'u2',
      reviewedAt: new Date(T0.getTime() + 7_200_000),
      summary: 'The checkout returned 502 for 20 minutes.',
    })
    expect((await postmortemStates(db, org, [incident])).get(incident)).toBe('done')
    const rows = await listResponseRows(db, org, [project], T0, new Date(T0.getTime() + 60_000))
    expect(rows[0]?.postmortem).toBe('done')
    const back = await savePostmortem(db, {
      orgId: org,
      incidentId: incident,
      userId: 'u1',
      status: 'review',
    })
    expect(back.ok && back.postmortem).toMatchObject({
      status: 'review',
      reviewedBy: null,
      reviewedAt: null,
    })
  })

  it('fills only the parts nobody wrote with the AI draft', async () => {
    const filled = await fillPostmortemBlanks(db, org, incident, {
      summary: 'AI summary',
      impact: 'Payments failed for 20 minutes.',
      cause: '',
      resolution: 'The pool was raised.',
      actions: ['Alert earlier'],
    })
    expect(filled).toEqual(['impact', 'resolution'])
    const after = await getPostmortem(db, org, incident)
    expect(after).toMatchObject({
      summary: 'The checkout returned 502 for 20 minutes.',
      impact: 'Payments failed for 20 minutes.',
      cause: '',
      resolution: 'The pool was raised.',
      actions: [{ text: 'Alert on the pool size', done: false }],
    })
  })

  it('keeps AI drafts apart from explanations', async () => {
    const draft = await startExplanation(db, {
      orgId: org,
      incidentId: incident,
      provider: 'openai',
      model: 'm',
      by: 'u1',
      purpose: 'postmortem',
    })
    expect(draft).not.toBeNull()
    // An explanation may run while a draft does.
    expect(
      await startExplanation(db, {
        orgId: org,
        incidentId: incident,
        provider: 'openai',
        model: 'm',
        by: 'u1',
      }),
    ).not.toBeNull()
    expect(
      await startExplanation(db, {
        orgId: org,
        incidentId: incident,
        provider: 'openai',
        model: 'm',
        by: 'u1',
        purpose: 'postmortem',
      }),
    ).toBeNull()
    expect(await listExplanations(db, org, incident, new Date(), 5, 'postmortem')).toHaveLength(1)
    expect(await listExplanations(db, org, incident)).toHaveLength(1)
  })
})
