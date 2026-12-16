import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import { resolveIncident } from './alerts'
import { type ExportKind, isExportKind } from './clickhouse/export'
import type { Db } from './client'

/**
 * Continuous export (migration 0062): an organization's raw rows go on their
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
  /** Per kind, the `inserted_at` from which it is sent. */
  kindStarts: Partial<Record<ExportKind, string>>
  /** Sending the past from a date, while it lasts or once it ended; null when never asked. */
  backfill: ExportBackfill | null
  createdAt: Date
}

/**
 * Sending the rows of a past period to a destination (migration 0090). Each
 * kind goes oldest first by its own time (`timestamp`, or `at` for payments),
 * from `from`, and only rows written up to `cap` (when the destination began
 * sending that kind): the rest the export already sent.
 */
export interface ExportBackfill {
  /** ClickHouse DateTime64(3) text, UTC. */
  from: string
  requestedAt: string
  kinds: Partial<Record<ExportKind, { cap: string; after: string; done: boolean }>>
  rowsSent: number
  error: string | null
  failingSince: string | null
  finishedAt: string | null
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
  kind_starts: unknown
  backfill: unknown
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
    kindStarts: object(row.kind_starts) as ExportDestination['kindStarts'],
    backfill: row.backfill ? (object(row.backfill) as unknown as ExportBackfill) : null,
    createdAt: row.created_at,
  }
}

/** The start of time for a backfill cursor: before any row. */
const BEGINNING = '1970-01-01 00:00:00.000'

/** True while a backfill still has rows to send. */
export function backfillPending(destination: Pick<ExportDestination, 'backfill'>): boolean {
  return Boolean(destination.backfill && !destination.backfill.finishedAt)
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
        kind_starts: JSON.stringify(Object.fromEntries(kinds.map((k) => [k, position(now)]))),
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
  const starts = Object.fromEntries(
    kinds.map((k) => [k, current.kindStarts[k] ?? current.positions[k] ?? position(now)]),
  )
  // A kind removed leaves the backfill too; one added waits for a new backfill.
  const backfill = current.backfill
    ? {
        ...current.backfill,
        kinds: Object.fromEntries(
          Object.entries(current.backfill.kinds).filter(([k]) => kinds.includes(k as ExportKind)),
        ),
      }
    : null
  if (backfill && !backfill.finishedAt && Object.values(backfill.kinds).every((k) => k?.done)) {
    backfill.finishedAt = now.toISOString()
  }
  await db
    .updateTable('export_destination')
    .set({
      ...base,
      secrets: JSON.stringify(secrets),
      positions: JSON.stringify(positions),
      kind_starts: JSON.stringify(starts),
      backfill: backfill ? JSON.stringify(backfill) : null,
      updated_at: now,
      // A change may fix what failed: the next run says.
      last_error: null,
      failing_since: null,
    })
    .where('org_id', '=', orgId)
    .where('id', '=', options.id)
    .execute()
  if (!input.enabled) {
    await resolveIncident(db, exportIncidentKey(options.id), now, { silent: true })
  }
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
  // Paused, it is not failing any more: its signal closes without a message.
  if (!enabled) await resolveIncident(db, exportIncidentKey(id), new Date(), { silent: true })
  return result.numUpdatedRows > 0n
}

/** The key of a destination's "export failing" signal. */
export const exportIncidentKey = (id: string) => `export:${id}:failing`

/** Stops at once; what was sent stays where it went. */
export async function deleteExportDestination(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('export_destination')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  await resolveIncident(db, exportIncidentKey(id), new Date(), { silent: true })
  return result.numDeletedRows > 0n
}

/**
 * Whether a destination's own interval has come (or it never ran); a
 * destination with a backfill is also picked between those times, to send
 * only the past.
 */
export function exportIntervalDue(
  destination: Pick<ExportDestination, 'lastRunAt' | 'everyMinutes'>,
  now = new Date(),
): boolean {
  return (
    !destination.lastRunAt ||
    destination.lastRunAt.getTime() <= now.getTime() - (destination.everyMinutes - 1) * 60_000
  )
}

/**
 * The destinations whose time has come: on, and never run or last run at
 * least their interval ago, or with a backfill still going. A minute of slack keeps a 5-minute destination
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
        // A backfill goes on at every run, whatever the destination's interval.
        sql<boolean>`backfill is not null and backfill->>'finishedAt' is null`,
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

/**
 * Starts sending the rows of each kind from `from` (a backfill), replacing one
 * that was going. Only rows written before the destination began sending that
 * kind go: what came after, it already sent.
 */
export async function requestExportBackfill(
  db: Db,
  orgId: string,
  id: string,
  from: Date,
  now = new Date(),
): Promise<boolean> {
  const current = await getExportDestination(db, orgId, id)
  if (!current) return false
  const backfill: ExportBackfill = {
    from: position(from),
    requestedAt: now.toISOString(),
    kinds: Object.fromEntries(
      current.kinds.map((k) => [
        k,
        {
          cap: current.kindStarts[k] ?? current.positions[k] ?? position(current.createdAt),
          after: BEGINNING,
          done: false,
        },
      ]),
    ),
    rowsSent: 0,
    error: null,
    failingSince: null,
    finishedAt: null,
  }
  const result = await db
    .updateTable('export_destination')
    .set({ backfill: JSON.stringify(backfill), updated_at: now })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

/** Stops a backfill; what it sent stays where it went. */
export async function cancelExportBackfill(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .updateTable('export_destination')
    .set({ backfill: null, updated_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

/** Saves how far a backfill got in one kind, as soon as a batch is delivered. */
export async function saveBackfillPosition(
  db: Db,
  id: string,
  kind: ExportKind,
  after: string,
  rows: number,
  done: boolean,
  now = new Date(),
) {
  await db
    .updateTable('export_destination')
    .set({
      backfill: sql`jsonb_set(
        jsonb_set(backfill, array['kinds', ${kind}::text], jsonb_build_object('cap', backfill->'kinds'->${kind}::text->'cap', 'after', ${after}::text, 'done', ${done}::boolean)),
        '{rowsSent}', to_jsonb(coalesce((backfill->>'rowsSent')::bigint, 0) + ${rows})
      )`,
      ...(rows > 0 ? { rows_sent: sql`rows_sent + ${rows}`, last_sent_at: now } : {}),
    })
    .where('id', '=', id)
    .where('backfill', 'is not', null)
    .execute()
}

/** The end of a backfill step: its error or none, and finished once every kind is done. */
export async function finishBackfillRun(
  db: Db,
  id: string,
  error: string | null,
  now = new Date(),
) {
  const at = now.toISOString()
  await db
    .updateTable('export_destination')
    .set({
      backfill: sql`backfill || jsonb_build_object(
        'error', ${error ? error.slice(0, 500) : null}::text,
        'failingSince', case when ${error}::text is null then null else coalesce(backfill->>'failingSince', ${at}::text) end,
        'finishedAt', case
          when ${error}::text is null and not exists (
            select 1 from jsonb_each(backfill->'kinds') as k(name, value)
            where not coalesce((k.value->>'done')::boolean, false)
          ) then ${at}::text
          else backfill->>'finishedAt' end
      )`,
    })
    .where('id', '=', id)
    .where('backfill', 'is not', null)
    .execute()
}
