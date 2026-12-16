import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Goals of a site: a page someone reached (`kind` page, `match` a path where
 * `*` stands for any part, like `/checkout/*` or `/thanks`) or an event the
 * script or the app sent (`kind` event, `match` its name). Traffic counts the
 * visitors who reached each one and can filter the whole page to their visits.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table traffic_goal (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      name text not null check (length(name) between 1 and 80),
      kind text not null check (kind in ('page', 'event')),
      match text not null check (length(match) between 1 and 300),
      created_by text not null default '',
      created_at timestamptz not null default now(),
      unique (project_id, kind, match)
    )`.execute(db)
  await sql`create index traffic_goal_org on traffic_goal (org_id, project_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table traffic_goal`.execute(db)
}
