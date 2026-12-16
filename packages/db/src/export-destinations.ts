import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import { type ExportKind, isExportKind } from './clickhouse/export'
import type { Db } from './client'

/**
 * Continuous export (migration 0059): an organization's raw rows go on their
 * own, as they are written, to a webhook or an S3-compatible bucket. A
 * destination starts with the rows written after it was made; the one-off
 * export covers the past.
 */
export interface ExportDestination {
  id: string
  orgId: string
  name: string
  type: 'webhook' | 's3'
  kinds: ExportKind[]
  /** Null: every product, those added later too. */
  projectIds: string[] | null
  format: 'ndjson' | 'csv'
  everyMinutes: number
  /** What is not secret. */
  config: Record<string, unknown>
  /** Keys of the secrets saved; their values stay in `secrets` of the row. */
  savedSecrets: string[]
  enabled: boolean
  /** Per kind, the `inserted_at` of the last row sent. */
  positions: Partial<Record<ExportKind, string>>
  lastRunAt: Date | null
  lastSentAt: Date | null
  lastError: string | null
  failingSince: Date | null
  rowsSent: number
  createdAt: Date
}

type Row = {
  id: string
  org_id: string
  name: string
  type: 'webhook' | 's3'
  kinds: string[]
  project_ids: string[] | null
  format: 'ndjson' | 'csv'
  every_minutes: number
  config: unknown
  secrets: unknown
  enabled: boolean
  positions: unknown
  last_run_at: Date | null
  last_sent_at: Date | null
  last_error: string | null
  failing_since: Date | null
  rows_sent: string | number
  created_at: Date
}

const object = (value: unknown) =>
  (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>

function toDestination(row: Row): ExportDestination {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    type: row.type,
    kinds: row.kinds.filter(isExportKind),
    projectIds: row.project_ids,
    format: row.format,
    everyMinutes: row.every_minutes,
    config: object(row.config),
    savedSecrets: Object.keys(object(row.secrets)),
    enabled: row.enabled,
    positions: object(row.positions) as ExportDestination['positions'],
    lastRunAt: row.last_run_at,
    lastSentAt: row.last_sent_at,
    lastError: row.last_error,
    failingSince: row.failing_since,
    rowsSent: Number(row.rows_sent),
    createdAt: row.created_at,
  }
}

/** ClickHouse DateTime64(3) text, the form positions are kept in. */
const position = (date: Date) => date.toISOString().replace('T', ' ').replace('Z', '')

export async function listExportDestinations(db: Db, orgId: string): Promise<ExportDestination[]> {
  const rows = await db
    .selectFrom('export_destination')
    .selectAll()
    .where('org_id', '=', orgId)
    .orderBy('created_at')
    .execute()
  return rows.map((row) => toDestination(row as Row))
}

/** One destination with its encrypted secrets, for whoever sends to it. */
export async function getExportDestination(
  db: Db,
  orgId: string,
  id: string,
): Promise<(ExportDestination & { secrets: Record<string, string> }) | null> {
  const row = await db
    .selectFrom('export_destination')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) return null
  return { ...toDestination(row as Row), secrets: object(row.secrets) as Record<string, string> }
}

export interface ExportDestinationInput {
  name: string
  type: 'webhook' | 's3'
  kinds: ExportKind[]
  projectIds: string[] | null
  format: 'ndjson' | 'csv'
  everyMinutes: number
  config: Record<string, unknown>
  /** Encrypted. A key left out keeps the saved value; null removes it. */
  secrets: Record<string, string | null>
  enabled: boolean
}

/**
 * Creates a destination, or changes one when `id` is given (its type stays).
 * A kind added starts at `now`: only rows written from then on are sent. A
 * kind removed forgets its position, so adding it back later starts fresh.
 */
export async function saveExportDestination(
  db: Db,
  orgId: string,
  input: ExportDestinationInput,
  options: { id?: string; createdBy?: string | null; now?: Date } = {},
): Promise<string> {
  const now = options.now ?? new Date()
  const kinds = [...new Set(input.kinds)]
  if (kinds.length === 0) throw new Error('Choose at least one kind of data.')
  const base = {
    name: input.name.trim().slice(0, 80),
    kinds,
    project_ids: input.projectIds && input.projectIds.length > 0 ? input.projectIds : null,
    format: input.format,
    every_minutes: input.everyMinutes,
    config: JSON.stringify(input.config),
    enabled: input.enabled,
  }
  if (!options.id) {
    const id = uuidv7()
    const secrets = Object.fromEntries(
      Object.entries(input.secrets).filter((entry): entry is [string, string] => entry[1] !== null),
    )
    await db
      .insertInto('export_destination')
      .values({
        id,
        org_id: orgId,
        type: input.type,
        ...base,
        secrets: JSON.stringify(secrets),
        positions: JSON.stringify(Object.fromEntries(kinds.map((k) => [k, position(now)]))),
        created_by: options.createdBy ?? null,
      })
      .execute()
    return id
  }
  const current = await getExportDestination(db, orgId, options.id)
  if (!current) throw new Error('No such destination.')
  const secrets: Record<string, string> = { ...current.secrets }
  for (const [key, value] of Object.entries(input.secrets)) {
    if (value === null) delete secrets[key]
    else secrets[key] = value
  }
  const positions = Object.fromEntries(kinds.map((k) => [k, current.positions[k] ?? position(now)]))
  await db
    .updateTable('export_destination')
    .set({
      ...base,
      secrets: JSON.stringify(secrets),
      positions: JSON.stringify(positions),
      updated_at: now,
      // A change may fix what failed: the next run says.
      last_error: null,
      failing_since: null,
    })
    .where('org_id', '=', orgId)
    .where('id', '=', options.id)
    .execute()
  return options.id
}

export async function setExportDestinationEnabled(
  db: Db,
  orgId: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const result = await db
    .updateTable('export_destination')
    .set({ enabled, updated_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

/** Stops at once; what was sent stays where it went. */
export async function deleteExportDestination(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('export_destination')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numDeletedRows > 0n
}

/**
 * The destinations whose time has come: on, and never run or last run at
 * least their interval ago. A minute of slack keeps a 5-minute destination
 * from skipping a beat when the previous run started a few seconds late.
 */
export async function dueExportDestinations(
  db: Db,
  now = new Date(),
): Promise<(ExportDestination & { secrets: Record<string, string> })[]> {
  const rows = await db
    .selectFrom('export_destination')
    .selectAll()
    .where('enabled', '=', true)
    .where((eb) =>
      eb.or([
        eb('last_run_at', 'is', null),
        eb(
          'last_run_at',
          '<=',
          sql<Date>`${now}::timestamptz - make_interval(mins => every_minutes - 1)`,
        ),
      ]),
    )
    .orderBy('last_run_at', (ob) => ob.nullsFirst())
    .execute()
  return rows.map((row) => ({
    ...toDestination(row as Row),
    secrets: object(row.secrets) as Record<string, string>,
  }))
}

/** Saves how far one kind got, as soon as a batch is delivered. */
export async function saveExportPosition(
  db: Db,
  id: string,
  kind: ExportKind,
  at: string,
  rows: number,
  now = new Date(),
) {
  await db
    .updateTable('export_destination')
    .set({
      positions: sql`positions || jsonb_build_object(${kind}::text, ${at}::text)`,
      rows_sent: sql`rows_sent + ${rows}`,
      last_sent_at: now,
    })
    .where('id', '=', id)
    .execute()
}

/** The end of a run: an error, or null when everything due went out. */
export async function finishExportRun(db: Db, id: string, error: string | null, now = new Date()) {
  await db
    .updateTable('export_destination')
    .set({
      last_run_at: now,
      last_error: error ? error.slice(0, 500) : null,
      failing_since: error ? sql`coalesce(failing_since, ${now}::timestamptz)` : null,
    })
    .where('id', '=', id)
    .execute()
}
