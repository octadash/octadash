import { Readable } from 'node:stream'
import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import {
  AUDIT_ACTIONS,
  type AuditAction,
  type AuditItem,
  type AuditVerb,
  isAuditAction,
} from './audit-actions'
import type { Db } from './client'

export * from './audit-actions'

/** Where a change came from. */
export type AuditVia = 'panel' | 'mcp' | 'api'

export interface AuditInput {
  orgId: string
  /** The person; null only when no one can be named. */
  actorId: string | null
  /** Their name as it is now; looked up when left out. */
  actorName?: string
  via: AuditVia
  /** The API token or AI app that made the change, for MCP and API. */
  tokenId?: string | null
  action: AuditAction
  targetId?: string | null
  targetName?: string | null
  projectId?: string | null
  /** What was sent, already without secrets; see `auditDetail`. */
  detail?: Record<string, unknown>
  at?: Date
}

const SECRET_KEY = /secret|token|password|passphrase|private|credential|api_?key|dsn|cookie/i
const MAX_TEXT = 300
const MAX_KEYS = 40
const MAX_DEPTH = 3

/**
 * What was sent, safe to keep: keys that name a secret are dropped, long text
 * is cut and deep objects are flattened, so a change never stores a key it
 * carried and a row stays small.
 */
export function auditDetail(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return null
  if (typeof input === 'string')
    return input.length > MAX_TEXT ? `${input.slice(0, MAX_TEXT)}…` : input
  if (typeof input === 'number' || typeof input === 'boolean') return input
  if (input instanceof Date) return input.toISOString()
  if (depth >= MAX_DEPTH) return Array.isArray(input) ? `[${input.length}]` : '{…}'
  if (Array.isArray(input)) return input.slice(0, MAX_KEYS).map((v) => auditDetail(v, depth + 1))
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input).slice(0, MAX_KEYS)) {
      if (SECRET_KEY.test(key) || value === undefined) continue
      out[key] = auditDetail(value, depth + 1)
    }
    return out
  }
  return null
}

const cut = (value: string | null | undefined, max: number) => (value ? value.slice(0, max) : null)

/** Keeps one change. The person's name is copied, so the line reads after they leave. */
export async function recordAudit(db: Db, input: AuditInput) {
  const [item] = AUDIT_ACTIONS[input.action]
  let actorName = input.actorName?.trim()
  if (!actorName && input.actorId) {
    const user = await db
      .selectFrom('auth_user')
      .select(['name', 'email'])
      .where(sql`id::text`, '=', input.actorId)
      .executeTakeFirst()
    actorName = user?.name?.trim() || user?.email
  }
  await db
    .insertInto('audit_event')
    .values({
      id: uuidv7((input.at ?? new Date()).getTime()),
      org_id: input.orgId,
      at: input.at ?? new Date(),
      actor_id: input.actorId,
      actor_name: (actorName || '?').slice(0, MAX_TEXT),
      via: input.via,
      token_id: input.tokenId ?? null,
      item,
      action: input.action,
      target_id: cut(input.targetId, 200),
      target_name: cut(input.targetName, MAX_TEXT),
      project_id: input.projectId ?? null,
      detail: JSON.stringify(auditDetail(input.detail ?? {}) ?? {}),
    })
    .execute()
}

export interface AuditFilter {
  item?: AuditItem | null
  actorId?: string | null
  projectId?: string | null
  from?: Date | null
  to?: Date | null
}

export interface AuditEntry {
  id: string
  at: Date
  actorId: string | null
  actorName: string
  via: string
  tokenId: string | null
  item: string
  action: string
  verb: AuditVerb | null
  targetId: string | null
  targetName: string | null
  projectId: string | null
  detail: Record<string, unknown>
}

function filtered(db: Db, orgId: string, filter: AuditFilter) {
  let query = db.selectFrom('audit_event').where('org_id', '=', orgId)
  if (filter.item) query = query.where('item', '=', filter.item)
  if (filter.actorId) query = query.where('actor_id', '=', filter.actorId)
  if (filter.projectId) query = query.where('project_id', '=', filter.projectId)
  if (filter.from) query = query.where('at', '>=', filter.from)
  if (filter.to) query = query.where('at', '<', filter.to)
  return query
}

const COLUMNS = [
  'id',
  'at',
  'actor_id',
  'actor_name',
  'via',
  'token_id',
  'item',
  'action',
  'target_id',
  'target_name',
  'project_id',
  'detail',
] as const

type Row = {
  id: string
  at: Date
  actor_id: string | null
  actor_name: string
  via: string
  token_id: string | null
  item: string
  action: string
  target_id: string | null
  target_name: string | null
  project_id: string | null
  detail: unknown
}

function toEntry(row: Row): AuditEntry {
  const known = isAuditAction(row.action) ? AUDIT_ACTIONS[row.action] : null
  return {
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    actorName: row.actor_name,
    via: row.via,
    tokenId: row.token_id,
    item: row.item,
    action: row.action,
    verb: known ? known[1] : null,
    targetId: row.target_id,
    targetName: row.target_name,
    projectId: row.project_id,
    detail: (row.detail as Record<string, unknown>) ?? {},
  }
}

/**
 * One page of the log, newest first. `before` is the id of the last line of
 * the page before: ids are time-ordered, so the next page starts under it.
 */
export async function listAudit(
  db: Db,
  orgId: string,
  filter: AuditFilter & { before?: string | null; limit?: number },
): Promise<{ entries: AuditEntry[]; next: string | null }> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500)
  let query = filtered(db, orgId, filter).select([...COLUMNS])
  if (filter.before) query = query.where('id', '<', filter.before)
  const rows = await query
    .orderBy('id', 'desc')
    .limit(limit + 1)
    .execute()
  const page = rows.slice(0, limit).map(toEntry)
  return { entries: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null }
}

/** The people who appear in the log, for the "Who" filter: members who left stay listed. */
export function auditActors(db: Db, orgId: string) {
  return db
    .selectFrom('audit_event')
    .select(['actor_id', sql<string>`max(actor_name)`.as('name')])
    .where('org_id', '=', orgId)
    .where('actor_id', 'is not', null)
    .groupBy('actor_id')
    .orderBy('name')
    .execute()
}

export const AUDIT_EXPORT_COLUMNS = [
  'at',
  'who',
  'who_id',
  'via',
  'token_id',
  'item',
  'action',
  'target',
  'target_id',
  'product',
  'detail',
] as const

const csvCell = (value: string) =>
  /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value

/**
 * The log for a period, oldest first, as CSV (with a header) or one JSON
 * object per line, read a thousand lines at a time so a long history never
 * sits in memory. The product is its slug, as in the other exports.
 */
export function exportAudit(
  db: Db,
  orgId: string,
  filter: AuditFilter,
  options: { format: 'csv' | 'ndjson'; products: { id: string; slug: string }[] },
): Readable {
  const slugs = new Map(options.products.map((p) => [p.id, p.slug]))
  async function* lines() {
    if (options.format === 'csv') yield `${AUDIT_EXPORT_COLUMNS.join(',')}\n`
    let after: string | null = null
    for (;;) {
      let query = filtered(db, orgId, filter).select([...COLUMNS])
      if (after) query = query.where('id', '>', after)
      const rows = await query.orderBy('id').limit(1000).execute()
      if (rows.length === 0) return
      let chunk = ''
      for (const row of rows) {
        const record = {
          at: row.at.toISOString(),
          who: row.actor_name,
          who_id: row.actor_id ?? '',
          via: row.via,
          token_id: row.token_id ?? '',
          item: row.item,
          action: row.action,
          target: row.target_name ?? '',
          target_id: row.target_id ?? '',
          product: row.project_id ? (slugs.get(row.project_id) ?? row.project_id) : '',
          detail: row.detail ?? {},
        }
        chunk +=
          options.format === 'csv'
            ? `${AUDIT_EXPORT_COLUMNS.map((column) => {
                const value = record[column]
                return csvCell(typeof value === 'string' ? value : JSON.stringify(value))
              }).join(',')}\n`
            : `${JSON.stringify(record)}\n`
      }
      yield chunk
      after = rows.at(-1)?.id ?? null
      if (rows.length < 1000) return
    }
  }
  return Readable.from(lines())
}
