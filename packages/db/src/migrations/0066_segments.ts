import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Segments: a named group of people of one product, by what they did ("did
 * signed_in at least 3 times in the last 30 days", "did not pay in the last
 * 60") or by a property of their profile ("plan is pro"). The rule is kept,
 * not the people, so a segment is always current. Product usage, funnels,
 * retention and event alerts can be filtered to one.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table segment (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      name text not null,
      rule jsonb not null,
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index segment_org on segment (org_id, project_id)`.execute(db)
  await sql`alter table event_alert add column segment_id uuid
    references segment (id) on delete set null`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table event_alert drop column segment_id`.execute(db)
  await sql`drop table segment`.execute(db)
}
