import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * In-app surveys of a product: an NPS question (0 to 10), a CSAT question (1
 * to 5) or a feedback button with free text. The browser script shows an
 * active one; the answers come back as events (`survey sent`), so results are
 * read from ClickHouse and nothing about the people is kept here.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table survey (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      kind text not null check (kind in ('nps', 'csat', 'feedback')),
      question text not null,
      after_days integer not null default 0 check (after_days between 0 and 365),
      active boolean not null default false,
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index survey_project on survey (project_id) where active`.execute(db)
  await sql`create index survey_org on survey (org_id, project_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table survey`.execute(db)
}
