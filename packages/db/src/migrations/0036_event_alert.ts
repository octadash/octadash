import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Event alerts: a fixed limit on an event of a product, filtered by its
 * properties ("call_tool_used with outcome = failed, at least 1 in 60 min").
 * The "Event alert" rule opens an emergency (or a signal, by `level`) in each
 * product that crosses it and closes it when the window falls back.
 *
 * `project_id` null: every product of the organization, each on its own.
 * `filters`: [{ property, op, value }], all must match.
 * `measure`: count of events, or sum of a number property (`measure_property`).
 * `comparison`: at_least (too many) or fewer_than (too few).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table event_alert (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid,
      name text not null,
      event text not null,
      filters jsonb not null default '[]',
      measure text not null default 'count',
      measure_property text,
      comparison text not null default 'at_least',
      threshold double precision not null,
      window_minutes integer not null,
      level text not null default 'emergency',
      enabled boolean not null default true,
      enabled_since timestamptz not null default now(),
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index event_alert_org on event_alert (org_id)`.execute(db)
  await sql`create index event_alert_enabled on event_alert (enabled) where enabled`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table event_alert`.execute(db)
}
