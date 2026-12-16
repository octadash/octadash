import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Continuous export, what was left for later (decisions-log "Continuous
 * export"):
 * - `kind_starts`: per kind, the `inserted_at` from which the destination
 *   sends it (when it was made, or when the kind was added). What was written
 *   up to then is what a backfill sends; what came after, the export already
 *   sent, so nothing goes twice.
 * - `backfill`: sending the past from a chosen date, in steps the worker takes
 *   between its runs: `{ from, requestedAt, kinds: { <kind>: { cap, after,
 *   done } }, rowsSent, error, failingSince, finishedAt }`. Null when none.
 * Destinations made before this read their kinds as started when they were
 * made.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table export_destination add column kind_starts jsonb not null default '{}'`.execute(
    db,
  )
  await sql`alter table export_destination add column backfill jsonb`.execute(db)
  await sql`
    update export_destination d
    set kind_starts = coalesce(
      (select jsonb_object_agg(k, to_char(d.created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS'))
       from unnest(d.kinds) as k),
      '{}'::jsonb
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table export_destination drop column backfill`.execute(db)
  await sql`alter table export_destination drop column kind_starts`.execute(db)
}
