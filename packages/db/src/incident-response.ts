import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import { NOTICE_KINDS } from './alerts'
import type { Db } from './client'
import { addIncidentEvents } from './emergency'
import type { AlertLevel, PostmortemStatus } from './schema'

/** The kind of an incident a person opened by hand. */
export const MANUAL_KIND = 'manual'
export const MANUAL_TITLE_MAX = 160
export const MANUAL_DESCRIPTION_MAX = 4000

export interface ManualIncidentInput {
  orgId: string
  projectId: string
  userId: string
  /** The person's name, for the messages ("Opened by Ana"). */
  userName: string
  title: string
  description: string
  level: AlertLevel
  /** The person takes it at once: nobody else is paged for it. */
  take: boolean
  at: Date
}

/**
 * Opens an incident by hand: something no check sees (a customer called, a
 * partner is down, a data leak). It is told on every channel right away, as
 * an emergency or quietly as a signal, escalates like any emergency unless
 * the person takes it, and only ends when someone closes it. Returns null
 * when the product is not the organization's.
 */
export async function openManualIncident(db: Db, input: ManualIncidentInput) {
  const project = await db
    .selectFrom('project')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.projectId)
    .executeTakeFirst()
  if (!project) return null
  const id = uuidv7(input.at.getTime())
  const row = await db
    .insertInto('incident')
    .values({
      id,
      org_id: input.orgId,
      project_id: input.projectId,
      monitor_id: null,
      parent_id: null,
      kind: MANUAL_KIND,
      level: input.level,
      dedupe_key: `${MANUAL_KIND}:${id}`,
      data: JSON.stringify({
        name: input.title,
        description: input.description,
        by: input.userName,
      }),
      channel_ids: null,
      started_at: input.at,
      notify_after: input.at,
      resolved_at: null,
      acknowledged_at: input.take ? input.at : null,
      acknowledged_by: input.take ? input.userId : null,
      notified_open_at: null,
      notified_resolve_at: null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await addIncidentEvents(db, input.orgId, [id], input.userId, 'opened', null, input.at)
  if (input.take) {
    await addIncidentEvents(
      db,
      input.orgId,
      [id],
      input.userId,
      'took',
      null,
      new Date(input.at.getTime() + 1),
    )
  }
  return row
}

// ---------------------------------------------------------------------------
// MTTA and MTTR

/** An emergency or signal of a period, with who took it first and when. */
export interface ResponseRow {
  id: string
  project_id: string
  kind: string
  level: AlertLevel
  data: unknown
  started_at: Date
  notify_after: Date
  resolved_at: Date | null
  /** The first "I'm on it", from anyone. */
  took_at: Date | null
  took_by: string | null
  /** Its post-mortem's state; null when nobody started one. */
  postmortem: PostmortemStatus | null
}

/** The most incidents a page or the MCP reads for one period. */
export const RESPONSE_LIMIT = 5000

/**
 * The incidents that started in a period, newest first, for MTTA and MTTR.
 * Only the ones people deal with: incidents grouped under another (one
 * product down because its server is) and notices stay out. `projectIds`
 * null means every product; an empty list matches nothing.
 */
export async function listResponseRows(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
  from: Date,
  to: Date,
): Promise<ResponseRow[]> {
  if (projectIds?.length === 0) return []
  let query = db
    .selectFrom('incident')
    .leftJoinLateral(
      (eb) =>
        eb
          .selectFrom('incident_event')
          .select(['incident_event.at', 'incident_event.user_id'])
          .whereRef('incident_event.incident_id', '=', 'incident.id')
          .where('incident_event.kind', '=', 'took')
          .orderBy('incident_event.at')
          .limit(1)
          .as('took'),
      (join) => join.onTrue(),
    )
    .leftJoin('postmortem', 'postmortem.incident_id', 'incident.id')
    .select([
      'postmortem.status as postmortem',
      'incident.id',
      'incident.project_id',
      'incident.kind',
      'incident.level',
      'incident.data',
      'incident.started_at',
      'incident.notify_after',
      'incident.resolved_at',
      sql<Date | null>`coalesce(took.at, incident.acknowledged_at)`.as('took_at'),
      sql<string | null>`coalesce(took.user_id::text, incident.acknowledged_by::text)`.as(
        'took_by',
      ),
    ])
    .where('incident.org_id', '=', orgId)
    .where('incident.parent_id', 'is', null)
    .where('incident.kind', 'not in', NOTICE_KINDS)
    .where('incident.started_at', '>=', from)
    .where('incident.started_at', '<', to)
  if (projectIds) query = query.where('incident.project_id', 'in', projectIds)
  return query.orderBy('incident.started_at', 'desc').limit(RESPONSE_LIMIT).execute()
}

export interface ResponseStats {
  count: number
  /** Someone said "I'm on it". */
  taken: number
  resolved: number
  open: number
  /** Mean time to acknowledge: from when people were told to the first "I'm on it". */
  mttaMs: number | null
  /** Mean time to resolve: from the start to the end. */
  mttrMs: number | null
}

/** How long until someone took it: counted from when people were told, never below zero. */
export function ackMs(row: ResponseRow): number | null {
  if (!row.took_at) return null
  const told = Math.max(row.notify_after.getTime(), row.started_at.getTime())
  return Math.max(0, row.took_at.getTime() - told)
}

/** How long it lasted, once over. */
export function resolveMs(row: ResponseRow): number | null {
  return row.resolved_at ? Math.max(0, row.resolved_at.getTime() - row.started_at.getTime()) : null
}

const mean = (values: number[]) =>
  values.length === 0 ? null : Math.round(values.reduce((a, b) => a + b, 0) / values.length)

export function responseStats(rows: readonly ResponseRow[]): ResponseStats {
  const acks = rows.map(ackMs).filter((v): v is number => v !== null)
  const fixes = rows.map(resolveMs).filter((v): v is number => v !== null)
  return {
    count: rows.length,
    taken: acks.length,
    resolved: fixes.length,
    open: rows.length - fixes.length,
    mttaMs: mean(acks),
    mttrMs: mean(fixes),
  }
}

/**
 * The stats split by a key: a row counts under each of its keys (a product
 * in two groups counts in both). Biggest first.
 */
export function responseBy<K>(
  rows: readonly ResponseRow[],
  keysOf: (row: ResponseRow) => readonly K[],
): { key: K; stats: ResponseStats }[] {
  const split = new Map<K, ResponseRow[]>()
  for (const row of rows) {
    for (const key of keysOf(row)) split.set(key, [...(split.get(key) ?? []), row])
  }
  return [...split.entries()]
    .map(([key, list]) => ({ key, stats: responseStats(list) }))
    .sort((a, b) => b.stats.count - a.stats.count)
}
