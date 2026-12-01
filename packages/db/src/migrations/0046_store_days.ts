import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `store_day`: for each app, report and day a store file brought, the hash
 * of that day's rows as last kept. Google Play rewrites each monthly file
 * every day with every day of the month again; only the days whose rows
 * changed are kept again, so the newest delivery of a day still wins and an
 * unchanged day is not stored thirty times. The rows live in ClickHouse
 * (`store_rows`).
 *
 * `connection.notice`: a warning that does not stop the reads, said on the
 * account's page (Google Play: the Reporting API is off, so no vitals).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table store_day (
      connection_id uuid not null references connection (id) on delete cascade,
      app_id text not null,
      report text not null,
      day date not null,
      hash text not null,
      at timestamptz not null default now(),
      primary key (connection_id, app_id, report, day)
    )`.execute(db)
  await sql`alter table connection add column notice text`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table connection drop column notice`.execute(db)
  await sql`drop table store_day`.execute(db)
}
