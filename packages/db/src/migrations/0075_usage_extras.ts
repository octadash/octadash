import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The North Star of a product (one event, counted as people who did it or as
 * times, week by week) and chart notes ("launched the new plan here"), shown
 * on the Product usage and Traffic charts. A note without a product is for
 * every product.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column north_star_event text`.execute(db)
  await sql`alter table project add column north_star_measure text not null default 'people'
    check (north_star_measure in ('people', 'count'))`.execute(db)
  await sql`
    create table chart_note (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid references project (id) on delete cascade,
      at timestamptz not null,
      text text not null,
      created_by uuid,
      created_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index chart_note_org_at on chart_note (org_id, at)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table chart_note`.execute(db)
  await sql`alter table project drop column north_star_measure`.execute(db)
  await sql`alter table project drop column north_star_event`.execute(db)
}
