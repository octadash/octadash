import { sql } from 'kysely'
import type { AnyDb } from '../client'

/** History can also come from Umami's raw events and from Google Analytics 4. */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table traffic_import drop constraint traffic_import_tool_check`.execute(db)
  await sql`
    alter table traffic_import add constraint traffic_import_tool_check
      check (tool in ('plausible', 'umami', 'google-analytics'))`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from traffic_import where tool <> 'plausible'`.execute(db)
  await sql`alter table traffic_import drop constraint traffic_import_tool_check`.execute(db)
  await sql`
    alter table traffic_import add constraint traffic_import_tool_check
      check (tool in ('plausible'))`.execute(db)
}
