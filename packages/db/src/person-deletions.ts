import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/** One deletion of a person's data, as the product settings list it. */
export interface PersonDeletion {
  id: string
  /** The hash the ingest stores for the person; never the id typed. */
  personHash: string
  requestedBy: string
  requestedAt: Date
  /** Rows found per table (deleted, or for costs kept without the id). */
  rows: Record<string, number>
}

/** Keeps the record of a deletion, after its rows were sent for deleting. */
export async function recordPersonDeletion(
  db: Db,
  input: {
    orgId: string
    projectId: string
    personHash: string
    requestedBy: string
    rows: Record<string, number>
  },
): Promise<PersonDeletion> {
  const row = await db
    .insertInto('person_deletion')
    .values({
      id: uuidv7(),
      org_id: input.orgId,
      project_id: input.projectId,
      person_hash: input.personHash,
      requested_by: input.requestedBy.slice(0, 300),
      rows: JSON.stringify(input.rows),
    })
    .returning(['id', 'person_hash', 'requested_by', 'requested_at', 'rows'])
    .executeTakeFirstOrThrow()
  return toDeletion(row)
}

/** A product's deletions, newest first. */
export async function listPersonDeletions(
  db: Db,
  orgId: string,
  projectId: string,
  limit = 50,
): Promise<PersonDeletion[]> {
  const rows = await db
    .selectFrom('person_deletion')
    .select(['id', 'person_hash', 'requested_by', 'requested_at', 'rows'])
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .orderBy('requested_at', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute()
  return rows.map(toDeletion)
}

function toDeletion(row: {
  id: string
  person_hash: string
  requested_by: string
  requested_at: Date
  rows: Record<string, unknown>
}): PersonDeletion {
  return {
    id: row.id,
    personHash: row.person_hash,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    rows: Object.fromEntries(Object.entries(row.rows).map(([table, n]) => [table, Number(n) || 0])),
  }
}
