import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/** A note on the charts at a moment ("launched the new plan"). */
export interface ChartNote {
  id: string
  /** Null: a note for every product. */
  projectId: string | null
  at: Date
  text: string
}

export const MAX_NOTE = 140

/** The notes of some products (and those for every product) in [from, to), oldest first. */
export async function listChartNotes(
  db: Db,
  orgId: string,
  projectIds: string[],
  from: Date,
  to: Date,
): Promise<ChartNote[]> {
  const rows = await db
    .selectFrom('chart_note')
    .select(['id', 'project_id', 'at', 'text'])
    .where('org_id', '=', orgId)
    .where((eb) =>
      projectIds.length > 0
        ? eb.or([eb('project_id', 'is', null), eb('project_id', 'in', projectIds)])
        : eb('project_id', 'is', null),
    )
    .where('at', '>=', from)
    .where('at', '<', to)
    .orderBy('at')
    .limit(500)
    .execute()
  return rows.map((r) => ({ id: r.id, projectId: r.project_id, at: r.at, text: r.text }))
}

export async function addChartNote(
  db: Db,
  orgId: string,
  input: { projectId: string | null; at: Date; text: string },
  userId: string | null,
): Promise<string> {
  const text = input.text.trim().slice(0, MAX_NOTE)
  if (!text) throw new Error('A note needs some text.')
  if (Number.isNaN(input.at.getTime())) throw new Error('A note needs a date.')
  const id = uuidv7()
  await db
    .insertInto('chart_note')
    .values({
      id,
      org_id: orgId,
      project_id: input.projectId,
      at: input.at,
      text,
      created_by: userId,
    })
    .execute()
  return id
}

export async function getChartNote(db: Db, orgId: string, id: string): Promise<ChartNote | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const row = await db
    .selectFrom('chart_note')
    .select(['id', 'project_id', 'at', 'text'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? { id: row.id, projectId: row.project_id, at: row.at, text: row.text } : null
}

export async function deleteChartNote(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('chart_note')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numDeletedRows > 0n
}
