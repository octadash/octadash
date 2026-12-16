import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

export interface ExternalIssueInput {
  orgId: string
  projectId: string | null
  connectionId: string
  subject: 'issue' | 'emergency'
  subjectId: string
  tracker: string
  externalId: string
  key: string
  url: string
  title: string
  createdBy: string
}

/** Keeps the link to an issue just opened on a tracker. */
export async function saveExternalIssue(db: Db, input: ExternalIssueInput) {
  return db
    .insertInto('external_issue')
    .values({
      id: uuidv7(),
      org_id: input.orgId,
      project_id: input.projectId,
      connection_id: input.connectionId,
      subject: input.subject,
      subject_id: input.subjectId,
      tracker: input.tracker,
      external_id: input.externalId,
      key: input.key.slice(0, 100),
      url: input.url.slice(0, 2000),
      title: input.title.slice(0, 300),
      created_by: input.createdBy.slice(0, 200),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
}

/** The issues opened from one error issue or emergency, oldest first. */
export async function listExternalIssues(
  db: Db,
  orgId: string,
  subject: 'issue' | 'emergency',
  subjectId: string,
) {
  return db
    .selectFrom('external_issue')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('subject', '=', subject)
    .where('subject_id', '=', subjectId)
    .orderBy('created_at')
    .execute()
}

export type ExternalIssueRow = Awaited<ReturnType<typeof listExternalIssues>>[number]

/** The tracker a product used last, to offer it first. */
export async function lastTrackerOf(db: Db, orgId: string, projectId: string) {
  const row = await db
    .selectFrom('external_issue')
    .select('connection_id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('connection_id', 'is not', null)
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst()
  return row?.connection_id ?? null
}
