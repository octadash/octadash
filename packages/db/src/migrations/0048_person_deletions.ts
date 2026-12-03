import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `person_deletion`: each time someone deleted a person's data from a product,
 * as the record a privacy law asks for (who asked, when, what was found). The
 * person is kept only as the hash the ingest stores for them, never the id
 * that was typed. `requested_by` is the panel user, or the AI app and the user
 * who approved it.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table person_deletion (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      person_hash text not null check (length(person_hash) = 32),
      requested_by text not null check (length(requested_by) between 1 and 300),
      requested_at timestamptz not null default now(),
      rows jsonb not null default '{}'
    )`.execute(db)
  await sql`create index person_deletion_project on person_deletion (project_id, requested_at desc)`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table person_deletion`.execute(db)
}
