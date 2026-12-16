import { randomUUID } from 'node:crypto'
import type { Db } from './client'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Goals one product keeps at most. */
export const MAX_GOALS = 20

export const GOAL_KINDS = ['page', 'event'] as const
export type GoalKind = (typeof GOAL_KINDS)[number]

export interface TrafficGoal {
  id: string
  projectId: string
  name: string
  kind: GoalKind
  /** A path (`*` for any part) or an event name. */
  match: string
}

export interface GoalInput {
  name: string
  kind: GoalKind
  match: string
}

/** What is wrong with a goal, or null. */
export function checkGoal(input: GoalInput): 'name' | 'kind' | 'match' | null {
  const name = input.name.trim()
  if (name.length < 1 || name.length > 80) return 'name'
  if (!(GOAL_KINDS as readonly string[]).includes(input.kind)) return 'kind'
  const match = input.match.trim()
  if (match.length < 1 || match.length > 300) return 'match'
  if (input.kind === 'page' && match.replaceAll('*', '') === '') return 'match'
  return null
}

const toGoal = (r: {
  id: string
  project_id: string
  name: string
  kind: GoalKind
  match: string
}): TrafficGoal => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  kind: r.kind,
  match: r.match,
})

/** The goals of some products, oldest first. */
export async function listGoals(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
): Promise<TrafficGoal[]> {
  if (projectIds?.length === 0) return []
  let query = db
    .selectFrom('traffic_goal')
    .select(['id', 'project_id', 'name', 'kind', 'match'])
    .where('org_id', '=', orgId)
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  const rows = await query.orderBy('created_at').orderBy('id').execute()
  return rows.map(toGoal)
}

export async function getGoal(db: Db, orgId: string, id: string): Promise<TrafficGoal | null> {
  if (!UUID.test(id)) return null
  const row = await db
    .selectFrom('traffic_goal')
    .select(['id', 'project_id', 'name', 'kind', 'match'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toGoal(row) : null
}

/**
 * Creates a goal, or changes one when `id` is given. 'full' when the product
 * has its 20, 'taken' when it already has a goal for the same page or event.
 */
export async function saveGoal(
  db: Db,
  orgId: string,
  projectId: string,
  input: GoalInput,
  createdBy: string,
  id?: string,
): Promise<TrafficGoal | 'full' | 'taken' | null> {
  const values = { name: input.name.trim(), kind: input.kind, match: input.match.trim() }
  const same = await db
    .selectFrom('traffic_goal')
    .select('id')
    .where('project_id', '=', projectId)
    .where('kind', '=', values.kind)
    .where('match', '=', values.match)
    .executeTakeFirst()
  if (same && same.id !== id) return 'taken'
  if (id) {
    const row = await db
      .updateTable('traffic_goal')
      .set(values)
      .where('org_id', '=', orgId)
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .returning(['id', 'project_id', 'name', 'kind', 'match'])
      .executeTakeFirst()
    return row ? toGoal(row) : null
  }
  const count = await db
    .selectFrom('traffic_goal')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('project_id', '=', projectId)
    .executeTakeFirstOrThrow()
  if (Number(count.n) >= MAX_GOALS) return 'full'
  const row = await db
    .insertInto('traffic_goal')
    .values({
      id: randomUUID(),
      org_id: orgId,
      project_id: projectId,
      ...values,
      created_by: createdBy,
    })
    .returning(['id', 'project_id', 'name', 'kind', 'match'])
    .executeTakeFirstOrThrow()
  return toGoal(row)
}

export async function deleteGoal(db: Db, orgId: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false
  const result = await db
    .deleteFrom('traffic_goal')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}
