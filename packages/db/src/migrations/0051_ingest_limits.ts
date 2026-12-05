import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Ingest limits. `source.rate_limit`: items a second the source may send, on
 * average (null: the install's default, 0: no limit), so one runaway app
 * cannot drown the others. `organization_settings.monthly_item_quota`: items
 * a month the organization takes before the ingest answers 429 (null: no
 * quota), a cap on disk and, later, the cloud plan. `source.ingest_rules`:
 * what the source's items lose before they are stored (log and trace
 * sampling, drop rules), every one counted.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table source
      add column rate_limit integer check (rate_limit between 0 and 1000000),
      add column ingest_rules jsonb not null default '{}'`.execute(db)
  await sql`
    alter table organization_settings
      add column monthly_item_quota bigint check (monthly_item_quota > 0)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table source drop column rate_limit, drop column ingest_rules`.execute(db)
  await sql`alter table organization_settings drop column monthly_item_quota`.execute(db)
}
