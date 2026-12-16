import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Saved charts: a line, bars or one number over a product's own events or
 * metrics, kept on the product and shown on its Product usage page, and on
 * the Overview and the TV when asked.
 *
 * - `source` is `event` (Product usage) or `metric` (OpenTelemetry metrics);
 *   `subject` is the event's or the metric's name.
 * - `measure`: for an event `count`, `people` or `sum` (of the number
 *   property `property`); for a metric one of the metric readings (`avg`,
 *   `max`, `increase`...).
 * - `filters` are the event's property filters or the metric's attribute
 *   filters, the same shape as alerts use; `by` splits it, one line per value.
 * - `period` is a preset (`today`, `24h`, `7d`, `30d`, `month`): a chart
 *   always shows its own recent stretch.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table saved_chart (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      name text not null check (length(name) between 1 and 80),
      source text not null check (source in ('event', 'metric')),
      subject text not null check (length(subject) between 1 and 200),
      measure text not null,
      property text,
      filters jsonb not null default '[]',
      by text,
      display text not null default 'line' check (display in ('line', 'bar', 'number')),
      period text not null default '7d' check (period in ('today', '24h', '7d', '30d', 'month')),
      on_overview boolean not null default false,
      on_tv boolean not null default false,
      position int not null default 0,
      created_by text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index saved_chart_project on saved_chart (org_id, project_id, position)`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table saved_chart`.execute(db)
}
