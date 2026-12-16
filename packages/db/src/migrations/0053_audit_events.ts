import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `audit_event`: who changed what in an organization, from the panel, the MCP
 * server or the REST API: a rule, a monitor, a channel, a member, a key, an
 * emergency taken or closed. One row per change, never edited. The person's
 * name is kept as it was, so the record still reads after they leave. `detail`
 * holds what was sent, without secrets. `item` and `action` are names the app
 * checks, so a new kind of change needs no migration.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table audit_event (
      id uuid primary key,
      org_id uuid not null,
      at timestamptz not null default now(),
      actor_id uuid,
      actor_name text not null check (length(actor_name) between 1 and 300),
      via text not null check (length(via) between 1 and 20),
      token_id uuid,
      item text not null check (length(item) between 1 and 40),
      action text not null check (length(action) between 1 and 60),
      target_id text check (length(target_id) <= 200),
      target_name text check (length(target_name) <= 300),
      project_id uuid,
      detail jsonb not null default '{}'
    )`.execute(db)
  await sql`create index audit_event_org on audit_event (org_id, at desc, id desc)`.execute(db)
  await sql`create index audit_event_item on audit_event (org_id, item, at desc)`.execute(db)
  await sql`create index audit_event_actor on audit_event (org_id, actor_id, at desc)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table audit_event`.execute(db)
}
