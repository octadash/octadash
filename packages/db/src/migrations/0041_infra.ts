import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Containers of a hosting platform (Coolify first), read every minute with
 * the organization's read-only token.
 *
 * `infra_resource`: what the platform runs (an app, a service, a database),
 * as last read. `project_id` is the product it belongs to, set by a person
 * (or their AI app); null until then, and nothing about it opens an
 * emergency. Only what Octadash shows is kept: never the platform's
 * variables, passwords or connection strings. `state_since` is when the
 * current state began; `deploying` the deploy running on it now; `gone_at`
 * when the platform stopped listing it (kept, with its history).
 *
 * `infra_event`: each change read, kept for the history: a state that
 * changed, a restart the platform counted, a deploy (one row per deploy,
 * updated as it moves: `key` is the deploy id), and resources that appeared
 * or went away. `project_id` is the product it belonged to at the time.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table infra_resource (
      connection_id uuid not null references connection (id) on delete cascade,
      id text not null check (length(id) between 1 and 200),
      org_id uuid not null,
      project_id uuid references project (id) on delete set null,
      kind text not null,
      name text not null,
      grp text not null default '',
      status text not null default '',
      state text not null default 'unknown',
      health text not null default 'unknown',
      state_since timestamptz not null default now(),
      restarts integer not null default 0,
      last_restart_at timestamptz,
      last_restart_reason text,
      gave_up boolean not null default false,
      url text,
      link text,
      deploying text,
      seen_at timestamptz not null default now(),
      gone_at timestamptz,
      created_at timestamptz not null default now(),
      primary key (connection_id, id)
    )`.execute(db)
  await sql`create index infra_resource_project on infra_resource (project_id) where project_id is not null`.execute(
    db,
  )
  await sql`create index infra_resource_org on infra_resource (org_id)`.execute(db)
  await sql`
    create table infra_event (
      id uuid primary key,
      org_id uuid not null,
      connection_id uuid not null references connection (id) on delete cascade,
      resource_id text not null,
      project_id uuid,
      kind text not null,
      key text not null default '',
      at timestamptz not null,
      data jsonb not null default '{}'
    )`.execute(db)
  await sql`create index infra_event_resource on infra_event (connection_id, resource_id, at desc)`.execute(
    db,
  )
  await sql`create index infra_event_project on infra_event (project_id, at desc) where project_id is not null`.execute(
    db,
  )
  await sql`create unique index infra_event_deploy on infra_event (connection_id, key) where kind = 'deploy'`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table infra_event`.execute(db)
  await sql`drop table infra_resource`.execute(db)
}
