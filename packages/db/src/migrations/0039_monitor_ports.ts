import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Monitors beyond HTTP, and pages checked for their content:
 * - `tcp` and `udp` kinds, their target kept in `url` as `tcp://host:port`,
 *   so everything that shows or groups monitors by address keeps working.
 * - `payload`: what a TCP monitor sends once connected, or the datagram a UDP
 *   monitor sends (a SIP OPTIONS, a DNS query).
 * - `keyword`: text the answer must contain; with `keyword_absent` (sites and
 *   /health only), text it must not contain ("Maintenance").
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat', 'tcp', 'udp'))`.execute(db)
  await sql`alter table monitor add column payload text
    check (payload is null or length(payload) <= 2000)`.execute(db)
  await sql`alter table monitor add column keyword text
    check (keyword is null or length(keyword) between 1 and 200)`.execute(db)
  await sql`alter table monitor add column keyword_absent boolean not null default false`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table monitor drop column keyword_absent`.execute(db)
  await sql`alter table monitor drop column keyword`.execute(db)
  await sql`alter table monitor drop column payload`.execute(db)
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat'))`.execute(db)
}
