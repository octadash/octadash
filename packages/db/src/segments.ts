import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/**
 * A segment's rule. People are counted by the id the app sends
 * (`distinct_id`, kept as a hash), so visitors the app never identified are in
 * no segment.
 *
 * - `did`: did `event` at least `times` times in the last `days` days.
 * - `did_not`: was seen in the product but did not do `event` in the last
 *   `days` days.
 * - `property`: their profile's `property` is `value`, contains it, or is set
 *   at all. Needs person profiles on in the product.
 */
export type SegmentRule =
  | { kind: 'did'; event: string; days: number; times: number }
  | { kind: 'did_not'; event: string; days: number }
  | { kind: 'property'; property: string; op: PropertyOp; value: string }

export const PROPERTY_OPS = ['is', 'contains', 'set'] as const
export type PropertyOp = (typeof PROPERTY_OPS)[number]

export const SEGMENT_KINDS = ['did', 'did_not', 'property'] as const
export const MAX_SEGMENT_DAYS = 180

export interface Segment {
  id: string
  projectId: string
  name: string
  rule: SegmentRule
}

/** A segment as the queries take it: its rule and the product it reads. */
export type SegmentFilter = SegmentRule & { projectId: string }

const NAME = /^[^\s].{0,199}$/s

/** The rule from what a form, the API or the database holds; null when it makes no sense. */
export function segmentRuleOf(value: unknown): SegmentRule | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const int = (x: unknown, min: number, max: number) => {
    const n = Number(x)
    return Number.isInteger(n) && n >= min && n <= max ? n : null
  }
  if (v.kind === 'did' || v.kind === 'did_not') {
    const event = text(v.event)
    const days = int(v.days, 1, MAX_SEGMENT_DAYS)
    if (!event || event.length > 200 || days === null) return null
    if (v.kind === 'did_not') return { kind: 'did_not', event, days }
    const times = v.times === undefined || v.times === '' ? 1 : int(v.times, 1, 10_000)
    return times === null ? null : { kind: 'did', event, days, times }
  }
  if (v.kind === 'property') {
    const property = text(v.property)
    const op = PROPERTY_OPS.find((o) => o === v.op)
    const value = op === 'set' ? '' : text(v.value)
    if (!property || property.length > 200 || !op || value.length > 200) return null
    if (op !== 'set' && !value) return null
    return { kind: 'property', property, op, value }
  }
  return null
}

type Row = { id: string; project_id: string; name: string; rule: unknown }

const toSegment = (row: Row): Segment | null => {
  const rule = segmentRuleOf(row.rule)
  return rule ? { id: row.id, projectId: row.project_id, name: row.name, rule } : null
}

/** The segments of some products, by name. */
export async function listSegments(
  db: Db,
  orgId: string,
  projectIds: string[],
): Promise<Segment[]> {
  if (projectIds.length === 0) return []
  const rows = await db
    .selectFrom('segment')
    .select(['id', 'project_id', 'name', 'rule'])
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
    .orderBy('name')
    .execute()
  return rows.map(toSegment).filter((s): s is Segment => s !== null)
}

export async function getSegment(db: Db, orgId: string, id: string): Promise<Segment | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const row = await db
    .selectFrom('segment')
    .select(['id', 'project_id', 'name', 'rule'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toSegment(row) : null
}

/** Creates a segment, or changes it when `id` is given. Returns its id, or null when not found. */
export async function saveSegment(
  db: Db,
  orgId: string,
  projectId: string,
  input: { name: string; rule: SegmentRule },
  userId: string | null,
  id?: string,
): Promise<string | null> {
  const name = input.name.trim().slice(0, 80)
  if (!NAME.test(name)) throw new Error('A segment needs a name.')
  const values = { name, rule: JSON.stringify(input.rule) }
  if (id) {
    const result = await db
      .updateTable('segment')
      .set({ ...values, updated_at: new Date() })
      .where('id', '=', id)
      .where('org_id', '=', orgId)
      .where('project_id', '=', projectId)
      .executeTakeFirst()
    return result.numUpdatedRows > 0n ? id : null
  }
  const created = uuidv7()
  await db
    .insertInto('segment')
    .values({ id: created, org_id: orgId, project_id: projectId, created_by: userId, ...values })
    .execute()
  return created
}

/**
 * Deletes a segment; alerts filtered to it go back to everyone. Surveys for
 * it are turned off first, so a question meant for a few never reaches all.
 */
export async function deleteSegment(db: Db, orgId: string, id: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await trx
      .updateTable('survey')
      .set({ active: false, updated_at: new Date() })
      .where('org_id', '=', orgId)
      .where('segment_id', '=', id)
      .execute()
    const result = await trx
      .deleteFrom('segment')
      .where('id', '=', id)
      .where('org_id', '=', orgId)
      .executeTakeFirst()
    return result.numDeletedRows > 0n
  })
}
