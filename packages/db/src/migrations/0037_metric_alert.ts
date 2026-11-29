import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Metric alerts: an OpenTelemetry metric above or below a limit over some
 * minutes ("queue size, last value, above 100 for 10 min", "CPU, min, above
 * 90 for 15 min"), filtered by its attributes. `group_by` opens one emergency
 * per value of an attribute (each queue, each host) instead of one per
 * product. `project_id` null: every product, each on its own.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table metric_alert (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid,
      name text not null,
      metric text not null,
      filters jsonb not null default '[]',
      agg text not null,
      group_by text,
      comparison text not null default 'above',
      threshold double precision not null,
      window_minutes integer not null,
      level text not null default 'emergency',
      enabled boolean not null default true,
      enabled_since timestamptz not null default now(),
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index metric_alert_org on metric_alert (org_id)`.execute(db)
  await sql`create index metric_alert_enabled on metric_alert (enabled) where enabled`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table metric_alert`.execute(db)
}
