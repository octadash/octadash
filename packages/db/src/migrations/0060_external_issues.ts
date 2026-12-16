import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Issues opened outside Octadash (GitHub Issues, Linear, Jira) from an error
 * issue or an emergency. Octadash only opens them: it keeps the tracker's key
 * and link so the error or emergency shows where the work went. The tracker
 * connection lives in `connection`; removing it keeps the links.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table external_issue (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid references project (id) on delete cascade,
      connection_id uuid references connection (id) on delete set null,
      subject text not null check (subject in ('issue', 'emergency')),
      subject_id text not null,
      tracker text not null,
      external_id text not null,
      key text not null,
      url text not null,
      title text not null,
      created_by text not null default '',
      created_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index external_issue_subject on external_issue (org_id, subject, subject_id)`.execute(
    db,
  )
  await sql`create index external_issue_project on external_issue (project_id, created_at desc)`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table external_issue`.execute(db)
}
