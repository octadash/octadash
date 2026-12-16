import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Provider status monitors: `status` reads a provider's public status page
 * (Statuspage JSON at /api/v2/summary.json) and is down while the provider
 * reports a partial or full outage. Its address stays in `url`.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat', 'tcp', 'udp', 'status'))`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from monitor where kind = 'status'`.execute(db)
  await sql`alter table monitor drop constraint monitor_kind_check`.execute(db)
  await sql`alter table monitor add constraint monitor_kind_check
    check (kind in ('site', 'health', 'heartbeat', 'tcp', 'udp'))`.execute(db)
}
