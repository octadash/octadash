import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Public status pages and maintenance windows.
 *
 * `status_page`: one public page for a product or a group, at
 * `/status/<slug>` (the slug is unique in the install, since the path is) or
 * on the owner's own domain. Nothing shows before it is published.
 * `status_page_component`: the monitors the page shows, renamed and put in
 * sections; a monitor that is not listed never shows.
 *
 * `status_incident`: what a person wrote about a problem, with its updates
 * (`status_incident_update`) and the monitors it affects
 * (`status_incident_monitor`), so one incident written on a group page also
 * shows on the page of each product it touches. Optionally tied to the
 * emergency it came from.
 *
 * `maintenance_window`: a planned time when emergencies do not open for the
 * products or monitors it covers (`maintenance_target`: a whole product when
 * `monitor_id` is null). `ended_checked_at` marks the window whose end the
 * worker already looked at, opening the emergency of a monitor still down.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table status_page (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid references project (id) on delete cascade,
      group_id uuid references product_group (id) on delete cascade,
      slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
      title text not null check (length(title) between 1 and 100),
      intro text check (length(intro) <= 1000),
      locale text not null default 'en' check (locale in ('en', 'pt-BR')),
      domain text unique check (length(domain) <= 253),
      published boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check ((project_id is null) <> (group_id is null))
    )`.execute(db)
  await sql`create index status_page_org on status_page (org_id)`.execute(db)

  await sql`
    create table status_page_component (
      page_id uuid not null references status_page (id) on delete cascade,
      monitor_id uuid not null references monitor (id) on delete cascade,
      name text not null check (length(name) between 1 and 80),
      section text not null default '' check (length(section) <= 80),
      position integer not null default 0,
      primary key (page_id, monitor_id)
    )`.execute(db)

  await sql`
    create table status_incident (
      id uuid primary key,
      org_id uuid not null,
      page_id uuid not null references status_page (id) on delete cascade,
      title text not null check (length(title) between 1 and 200),
      impact text not null check (impact in ('minor', 'major', 'critical')),
      state text not null check (state in ('investigating', 'identified', 'monitoring', 'resolved')),
      emergency_id uuid,
      created_by text,
      started_at timestamptz not null,
      resolved_at timestamptz,
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index status_incident_page on status_incident (page_id, started_at desc)`.execute(
    db,
  )
  await sql`create index status_incident_org on status_incident (org_id, started_at desc)`.execute(
    db,
  )

  await sql`
    create table status_incident_monitor (
      status_incident_id uuid not null references status_incident (id) on delete cascade,
      monitor_id uuid not null references monitor (id) on delete cascade,
      primary key (status_incident_id, monitor_id)
    )`.execute(db)
  await sql`create index status_incident_monitor_monitor on status_incident_monitor (monitor_id)`.execute(
    db,
  )

  await sql`
    create table status_incident_update (
      id uuid primary key,
      status_incident_id uuid not null references status_incident (id) on delete cascade,
      state text not null check (state in ('investigating', 'identified', 'monitoring', 'resolved')),
      body text not null check (length(body) between 1 and 5000),
      user_id text,
      at timestamptz not null default now()
    )`.execute(db)
  await sql`create index status_incident_update_incident on status_incident_update (status_incident_id, at)`.execute(
    db,
  )

  await sql`
    create table maintenance_window (
      id uuid primary key,
      org_id uuid not null,
      title text not null check (length(title) between 1 and 200),
      body text check (length(body) <= 5000),
      starts_at timestamptz not null,
      ends_at timestamptz not null,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      ended_checked_at timestamptz,
      check (ends_at > starts_at)
    )`.execute(db)
  await sql`create index maintenance_window_org on maintenance_window (org_id, ends_at)`.execute(db)
  await sql`create index maintenance_window_ends on maintenance_window (ends_at) where ended_checked_at is null`.execute(
    db,
  )

  await sql`
    create table maintenance_target (
      window_id uuid not null references maintenance_window (id) on delete cascade,
      project_id uuid not null references project (id) on delete cascade,
      monitor_id uuid references monitor (id) on delete cascade,
      unique nulls not distinct (window_id, project_id, monitor_id)
    )`.execute(db)
  await sql`create index maintenance_target_project on maintenance_target (project_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table maintenance_target`.execute(db)
  await sql`drop table maintenance_window`.execute(db)
  await sql`drop table status_incident_update`.execute(db)
  await sql`drop table status_incident_monitor`.execute(db)
  await sql`drop table status_incident`.execute(db)
  await sql`drop table status_page_component`.execute(db)
  await sql`drop table status_page`.execute(db)
}
