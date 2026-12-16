import type { Db } from './client'
import type { PostmortemStatus } from './schema'

export type { PostmortemStatus }

export const POSTMORTEM_STATUSES: readonly PostmortemStatus[] = ['draft', 'review', 'done']
export const POSTMORTEM_FIELDS = ['summary', 'impact', 'cause', 'resolution'] as const
export type PostmortemField = (typeof POSTMORTEM_FIELDS)[number]

/** The longest a written part can be. */
export const POSTMORTEM_TEXT_MAX = 20_000
export const POSTMORTEM_ACTIONS_MAX = 30
export const POSTMORTEM_ACTION_MAX = 500

export interface PostmortemAction {
  text: string
  done: boolean
}

export interface Postmortem {
  incidentId: string
  status: PostmortemStatus
  summary: string
  impact: string
  cause: string
  resolution: string
  actions: PostmortemAction[]
  createdBy: string | null
  updatedBy: string | null
  reviewedBy: string | null
  reviewedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** Actions as kept: text cut and trimmed, empty ones dropped, at most 30. */
export function cleanActions(value: unknown): PostmortemAction[] {
  if (!Array.isArray(value)) return []
  return value
    .map((a) => ({
      text: typeof a?.text === 'string' ? a.text.trim().slice(0, POSTMORTEM_ACTION_MAX) : '',
      done: a?.done === true,
    }))
    .filter((a) => a.text.length > 0)
    .slice(0, POSTMORTEM_ACTIONS_MAX)
}

type Row = {
  incident_id: string
  status: PostmortemStatus
  summary: string
  impact: string
  cause: string
  resolution: string
  actions: unknown
  created_by: string | null
  updated_by: string | null
  reviewed_by: string | null
  reviewed_at: Date | null
  created_at: Date
  updated_at: Date
}

const toPostmortem = (r: Row): Postmortem => ({
  incidentId: r.incident_id,
  status: r.status,
  summary: r.summary,
  impact: r.impact,
  cause: r.cause,
  resolution: r.resolution,
  actions: cleanActions(r.actions),
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  reviewedBy: r.reviewed_by,
  reviewedAt: r.reviewed_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export async function getPostmortem(
  db: Db,
  orgId: string,
  incidentId: string,
): Promise<Postmortem | null> {
  const row = await db
    .selectFrom('postmortem')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('incident_id', '=', incidentId)
    .executeTakeFirst()
  return row ? toPostmortem(row as Row) : null
}

/** The state of each incident's post-mortem, for lists. */
export async function postmortemStates(
  db: Db,
  orgId: string,
  incidentIds: string[],
): Promise<Map<string, PostmortemStatus>> {
  if (incidentIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('postmortem')
    .select(['incident_id', 'status'])
    .where('org_id', '=', orgId)
    .where('incident_id', 'in', incidentIds)
    .execute()
  return new Map(rows.map((r) => [r.incident_id, r.status]))
}

export interface PostmortemChange {
  orgId: string
  incidentId: string
  userId: string | null
  /** Only the parts given change. */
  summary?: string
  impact?: string
  cause?: string
  resolution?: string
  actions?: PostmortemAction[]
  status?: PostmortemStatus
  /**
   * When the page was loaded: if someone saved after it, nothing changes
   * (two people writing at once never erase each other). Null for the first save.
   */
  since?: Date | null
  at?: Date
}

export type SaveResult =
  { ok: true; postmortem: Postmortem } | { ok: false; reason: 'changed' | 'notFound' }

/**
 * Writes an incident's post-mortem, creating it on the first save. Done keeps
 * who marked it and when; going back to draft or review clears that.
 */
export async function savePostmortem(db: Db, change: PostmortemChange): Promise<SaveResult> {
  const at = change.at ?? new Date()
  return db.transaction().execute(async (trx) => {
    const incident = await trx
      .selectFrom('incident')
      .select('id')
      .where('org_id', '=', change.orgId)
      .where('id', '=', change.incidentId)
      .executeTakeFirst()
    if (!incident) return { ok: false, reason: 'notFound' } as const
    const current = await trx
      .selectFrom('postmortem')
      .selectAll()
      .where('incident_id', '=', change.incidentId)
      .forUpdate()
      .executeTakeFirst()
    if (
      current &&
      change.since !== undefined &&
      (change.since === null || current.updated_at.getTime() > change.since.getTime())
    )
      return { ok: false, reason: 'changed' } as const

    const text = (value: string | undefined) =>
      value === undefined ? undefined : value.trim().slice(0, POSTMORTEM_TEXT_MAX)
    const parts = {
      summary: text(change.summary),
      impact: text(change.impact),
      cause: text(change.cause),
      resolution: text(change.resolution),
    }
    const actions =
      change.actions === undefined ? undefined : JSON.stringify(cleanActions(change.actions))
    const status = change.status
    const review =
      status === undefined || status === current?.status
        ? {}
        : status === 'done'
          ? { reviewed_by: change.userId, reviewed_at: at }
          : { reviewed_by: null, reviewed_at: null }
    const defined = <T extends object>(o: T) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

    const row = current
      ? await trx
          .updateTable('postmortem')
          .set({
            ...defined({ ...parts, actions, status }),
            ...review,
            updated_by: change.userId,
            updated_at: at,
          })
          .where('incident_id', '=', change.incidentId)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await trx
          .insertInto('postmortem')
          .values({
            incident_id: change.incidentId,
            org_id: change.orgId,
            ...defined({ ...parts, actions, status }),
            ...review,
            created_by: change.userId,
            updated_by: change.userId,
            created_at: at,
            updated_at: at,
          })
          .returningAll()
          .executeTakeFirstOrThrow()
    return { ok: true, postmortem: toPostmortem(row as Row) } as const
  })
}

export interface PostmortemDraft {
  summary: string
  impact: string
  cause: string
  resolution: string
  actions: string[]
}

/**
 * Puts an AI draft into the parts nobody wrote yet; what a person wrote is
 * never replaced. Actions are added only when there are none. Returns the
 * parts it filled.
 */
export async function fillPostmortemBlanks(
  db: Db,
  orgId: string,
  incidentId: string,
  draft: PostmortemDraft,
  at = new Date(),
): Promise<(PostmortemField | 'actions')[]> {
  return db.transaction().execute(async (trx) => {
    await trx
      .insertInto('postmortem')
      .values({ incident_id: incidentId, org_id: orgId, created_at: at, updated_at: at })
      .onConflict((oc) => oc.column('incident_id').doNothing())
      .execute()
    const current = await trx
      .selectFrom('postmortem')
      .selectAll()
      .where('incident_id', '=', incidentId)
      .where('org_id', '=', orgId)
      .forUpdate()
      .executeTakeFirst()
    if (!current) return []
    const filled: (PostmortemField | 'actions')[] = []
    const set: Partial<Record<PostmortemField, string>> = {}
    for (const field of POSTMORTEM_FIELDS) {
      const value = draft[field].trim().slice(0, POSTMORTEM_TEXT_MAX)
      if (current[field].trim() === '' && value) {
        set[field] = value
        filled.push(field)
      }
    }
    const actions = cleanActions(draft.actions.map((text) => ({ text, done: false })))
    const addActions = cleanActions(current.actions).length === 0 && actions.length > 0
    if (filled.length === 0 && !addActions) return []
    await trx
      .updateTable('postmortem')
      .set({
        ...set,
        ...(addActions ? { actions: JSON.stringify(actions) } : {}),
        updated_at: at,
      })
      .where('incident_id', '=', incidentId)
      .execute()
    if (addActions) filled.push('actions')
    return filled
  })
}
