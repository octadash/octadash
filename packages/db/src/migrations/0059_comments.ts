import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Comments with mentions. An error issue gets its own thread of comments
 * (`issue_comment`); an emergency already has notes (`incident_event` of kind
 * `note`), which now keep who they mention. A mention is a member's id: they
 * hear about it as they chose in Notifications (e-mail by default).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table issue_comment (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null,
      issue_id uuid not null references error_issue (id) on delete cascade,
      author_id uuid,
      body text not null,
      mentions uuid[] not null default '{}',
      created_at timestamptz not null default now(),
      deleted_at timestamptz
    )`.execute(db)
  await sql`create index issue_comment_issue on issue_comment (org_id, issue_id, created_at)`.execute(
    db,
  )
  await sql`alter table incident_event add column mentions uuid[]`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table incident_event drop column mentions`.execute(db)
  await sql`drop table issue_comment`.execute(db)
}
