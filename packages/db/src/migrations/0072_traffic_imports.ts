import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Traffic history brought from another tool: one row per file someone
 * imported, with the days it covers and its totals. The numbers themselves
 * live in ClickHouse (`imported_traffic`), under the same id.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table traffic_import (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      tool text not null check (tool in ('plausible')),
      file_name text not null default '',
      first_day date not null,
      last_day date not null,
      pageviews bigint not null default 0,
      visitors bigint not null default 0,
      created_by text not null default '',
      created_at timestamptz not null default now(),
      check (last_day >= first_day)
    )`.execute(db)
  await sql`create index traffic_import_org on traffic_import (org_id, project_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table traffic_import`.execute(db)
}
