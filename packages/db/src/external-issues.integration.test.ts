import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { lastTrackerOf, listExternalIssues, saveExternalIssue } from './external-issues'
import { migrateToLatest } from './migrate'
import { createConnection, deleteConnection } from './money'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005e1'

describe.skipIf(!url)('external issues (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  const linear = randomUUID()
  const github = randomUUID()
  const subject = randomUUID()

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Tracker Shop' })).id
    for (const [id, integration] of [
      [linear, 'linear'],
      [github, 'github_issues'],
    ] as const)
      await createConnection(db, org, id, {
        integration,
        name: integration,
        secrets: '{}',
        keyHint: 'ab12',
        webhookToken: randomUUID().replaceAll('-', ''),
      })
  })

  afterAll(async () => {
    await db.deleteFrom('external_issue').where('org_id', '=', org).execute()
    await db.deleteFrom('connection').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  const save = (connectionId: string, key: string) =>
    saveExternalIssue(db, {
      orgId: org,
      projectId: shop,
      connectionId,
      subject: 'issue',
      subjectId: subject,
      tracker: connectionId === linear ? 'linear' : 'github_issues',
      externalId: key,
      key,
      url: `https://tracker.example.com/${key}`,
      title: 'TypeError in checkout',
      createdBy: 'Dana',
    })

  it('lists the issues opened from an error and offers the last tracker first', async () => {
    await save(github, '#1')
    await save(linear, 'ENG-7')
    const rows = await listExternalIssues(db, org, 'issue', subject)
    expect(rows.map((r) => r.key)).toEqual(['#1', 'ENG-7'])
    expect(await lastTrackerOf(db, org, shop)).toBe(linear)
    expect(await listExternalIssues(db, org, 'emergency', subject)).toHaveLength(0)
  })

  it('keeps the links when the tracker is removed', async () => {
    await deleteConnection(db, org, linear)
    const rows = await listExternalIssues(db, org, 'issue', subject)
    expect(rows).toHaveLength(2)
    expect(rows[1]?.connection_id).toBeNull()
    expect(await lastTrackerOf(db, org, shop)).toBe(github)
  })
})
