import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Service levels (SLA and SLO).
 *
 * - `monitor_outage`: each stretch a monitor was down, written with its state
 *   (`setMonitorStatus`), so availability is measured in time and not in
 *   checks. At most one open outage per monitor.
 * - `slo_target` on `monitor` and `project`: the availability promised, in
 *   percent (99.9). Null: no target.
 *
 * Past outages are filled from the down emergencies already kept; monitors
 * down right now get an open outage from when they went down.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table monitor_outage (
      id uuid primary key default gen_random_uuid(),
      org_id uuid not null,
      project_id uuid not null,
      monitor_id uuid not null references monitor (id) on delete cascade,
      started_at timestamptz not null,
      ended_at timestamptz,
      check (ended_at is null or ended_at >= started_at)
    )`.execute(db)
  await sql`create index monitor_outage_monitor on monitor_outage (monitor_id, started_at)`.execute(
    db,
  )
  await sql`create index monitor_outage_org on monitor_outage (org_id, started_at)`.execute(db)
  await sql`
    create unique index monitor_outage_open on monitor_outage (monitor_id)
    where ended_at is null`.execute(db)

  await sql`
    alter table monitor add column slo_target double precision
      check (slo_target > 0 and slo_target < 100)`.execute(db)
  await sql`
    alter table project add column slo_target double precision
      check (slo_target > 0 and slo_target < 100)`.execute(db)

  await sql`
    insert into monitor_outage (org_id, project_id, monitor_id, started_at, ended_at)
    select i.org_id, m.project_id, i.monitor_id, i.started_at, i.resolved_at
    from incident i
    join monitor m on m.id = i.monitor_id
    where i.kind in ('monitor_down', 'heartbeat_missed')
      and (i.resolved_at is not null or (m.status = 'down' and not m.paused))`.execute(db)
  await sql`
    insert into monitor_outage (org_id, project_id, monitor_id, started_at)
    select m.org_id, m.project_id, m.id, coalesce(m.status_since, now())
    from monitor m
    where m.status = 'down' and not m.paused
      and not exists (
        select 1 from monitor_outage o where o.monitor_id = m.id and o.ended_at is null
      )`.execute(db)
}
