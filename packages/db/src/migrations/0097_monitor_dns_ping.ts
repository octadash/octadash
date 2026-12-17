import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Ping monitors: the `ping` kind, its target in `url` as `ping://host`.
 *
 * DNS monitors: the `dns` kind, its target kept in `url` as
 * `dns://host/TYPE` and the value it must answer in `keyword`.
 * `dns_answer` is the last answer seen twice in a row (sorted records), kept
 * so a change is told even across a restart of the worker.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat', 'tcp', 'udp', 'status', 'dns', 'ping'))`.execute(
    db,
  )
  await sql`alter table monitor add column dns_answer text[]`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from monitor where kind in ('dns', 'ping')`.execute(db)
  await sql`alter table monitor drop column dns_answer`.execute(db)
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat', 'tcp', 'udp', 'status'))`.execute(db)
}
