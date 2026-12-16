import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * On call and escalation.
 *
 * - `oncall_schedule`: who receives emergencies when. People take turns
 *   (`members`, in order), each for `shift_days`, handing over at
 *   `handoff_time` in `time_zone`; the first turn starts on `starts_on`. A
 *   member who left the organization is skipped.
 * - `oncall_override`: someone covers a stretch of a schedule (a holiday, a
 *   swap). The newest one wins where two overlap.
 * - `escalation_policy`: what happens when an emergency opens and nobody takes
 *   it: steps, each telling people on call, chosen people or channels, then
 *   waiting `minutes` before the next; the whole list runs again `repeat`
 *   times. It covers its products and groups, or every product when both are
 *   empty; the most specific one wins.
 * - `incident`: where its escalation is (`escalation_*`) and when the next
 *   step is due (`escalate_at`). Taking it stops it.
 * - `incident_event`: three more kinds for the timeline: `opened` (a person
 *   opened it by hand), `paged` (a step told people and channels, with who),
 *   `escalated` (the policy ran out with nobody on it).
 * - `calendar_feed`: a private link per person that calendars subscribe to,
 *   stored as a hash and shown once.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table oncall_schedule (
      id uuid primary key,
      org_id uuid not null,
      name text not null check (length(name) between 1 and 80),
      time_zone text not null,
      members text[] not null default '{}',
      shift_days int not null default 7 check (shift_days between 1 and 28),
      starts_on text not null check (starts_on ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      handoff_time text not null default '09:00' check (handoff_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index oncall_schedule_org on oncall_schedule (org_id)`.execute(db)

  await sql`
    create table oncall_override (
      id uuid primary key,
      org_id uuid not null,
      schedule_id uuid not null references oncall_schedule (id) on delete cascade,
      user_id text not null,
      starts_at timestamptz not null,
      ends_at timestamptz not null,
      note text,
      created_by text,
      created_at timestamptz not null default now(),
      check (ends_at > starts_at)
    )`.execute(db)
  await sql`create index oncall_override_schedule on oncall_override (schedule_id, ends_at)`.execute(
    db,
  )

  await sql`
    create table escalation_policy (
      id uuid primary key,
      org_id uuid not null,
      name text not null check (length(name) between 1 and 80),
      project_ids uuid[] not null default '{}',
      group_ids uuid[] not null default '{}',
      steps jsonb not null default '[]',
      repeat int not null default 0 check (repeat between 0 and 9),
      enabled boolean not null default true,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index escalation_policy_org on escalation_policy (org_id)`.execute(db)

  await sql`
    alter table incident
      add column escalation_policy_id uuid references escalation_policy (id) on delete set null,
      add column escalation_step int,
      add column escalation_round int not null default 0,
      add column escalate_at timestamptz`.execute(db)
  await sql`
    create index incident_escalate on incident (escalate_at)
    where escalate_at is not null and resolved_at is null and acknowledged_at is null`.execute(db)

  await sql`alter table incident_event drop constraint incident_event_kind_check`.execute(db)
  await sql`
    alter table incident_event add constraint incident_event_kind_check
    check (kind in ('took', 'note', 'closed', 'opened', 'paged', 'escalated'))`.execute(db)

  await sql`
    create table calendar_feed (
      id uuid primary key,
      org_id uuid not null,
      user_id text not null,
      token_hash text not null unique,
      created_at timestamptz not null default now(),
      last_used_at timestamptz,
      unique (org_id, user_id)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table calendar_feed`.execute(db)
  await sql`delete from incident_event where kind in ('opened', 'paged', 'escalated')`.execute(db)
  await sql`alter table incident_event drop constraint incident_event_kind_check`.execute(db)
  await sql`
    alter table incident_event add constraint incident_event_kind_check
    check (kind in ('took', 'note', 'closed'))`.execute(db)
  await sql`
    alter table incident
      drop column escalate_at,
      drop column escalation_round,
      drop column escalation_step,
      drop column escalation_policy_id`.execute(db)
  await sql`drop table escalation_policy`.execute(db)
  await sql`drop table oncall_override`.execute(db)
  await sql`drop table oncall_schedule`.execute(db)
}
