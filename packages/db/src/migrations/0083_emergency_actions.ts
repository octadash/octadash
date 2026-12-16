import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Safe actions on an emergency.
 *
 * - `emergency_action`: a request the owner set up for a product ("Restart
 *   the API" calling the platform's restart endpoint, "Clear the cache"), with
 *   a note on when to use it. One header may carry a secret, kept encrypted
 *   with OCTADASH_SECRET and never shown again.
 * - `action_run`: each time a person ran one on an emergency, with what the
 *   address answered. It keeps the action's name, so a deleted action still
 *   reads in the emergency's history. Octadash never runs an action by itself.
 * - `incident_event.kind = 'action'`: the run in the emergency's timeline.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table emergency_action (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      name text not null,
      note text not null default '',
      method text not null default 'POST' check (method in ('POST', 'PUT', 'GET')),
      url text not null,
      header_name text,
      header_value text,
      body text,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index emergency_action_project on emergency_action (org_id, project_id)`.execute(
    db,
  )
  await sql`
    create table action_run (
      id uuid primary key,
      org_id uuid not null,
      action_id uuid references emergency_action (id) on delete set null,
      action_name text not null,
      incident_id uuid not null,
      user_id text,
      via text not null default 'panel' check (via in ('panel', 'mcp', 'api')),
      started_at timestamptz not null default now(),
      finished_at timestamptz,
      status integer,
      ok boolean,
      detail text
    )`.execute(db)
  await sql`create index action_run_incident on action_run (incident_id, started_at desc)`.execute(
    db,
  )
  await sql`alter table incident_event drop constraint incident_event_kind_check`.execute(db)
  await sql`
    alter table incident_event add constraint incident_event_kind_check
    check (kind in ('took', 'note', 'closed', 'opened', 'paged', 'escalated', 'action'))`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from incident_event where kind = 'action'`.execute(db)
  await sql`alter table incident_event drop constraint incident_event_kind_check`.execute(db)
  await sql`
    alter table incident_event add constraint incident_event_kind_check
    check (kind in ('took', 'note', 'closed', 'opened', 'paged', 'escalated'))`.execute(db)
  await sql`drop table action_run`.execute(db)
  await sql`drop table emergency_action`.execute(db)
}
