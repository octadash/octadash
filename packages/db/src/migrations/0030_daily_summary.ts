import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The daily summary: once a day, at an hour of the organization's time zone,
 * what changed in each product since the day before, sent through the alert
 * channels (e-mail is one of them). On by default at 08:00 to every enabled
 * channel; `summary_channel_ids` null means every one. `daily_summary` keeps
 * the days already sent, so a restart or two workers never send one twice.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table organization_settings
      add column summary_enabled boolean not null default true,
      add column summary_hour smallint not null default 8 check (summary_hour between 0 and 23),
      add column summary_channel_ids uuid[]`.execute(db)
  await sql`
    create table daily_summary (
      org_id uuid not null,
      day date not null,
      sent_at timestamptz not null default now(),
      primary key (org_id, day)
    )`.execute(db)
  await sql`alter table notification drop constraint notification_event_check`.execute(db)
  await sql`
    alter table notification add constraint notification_event_check
      check (event in ('open', 'resolve', 'summary'))`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from notification where event = 'summary'`.execute(db)
  await sql`alter table notification drop constraint notification_event_check`.execute(db)
  await sql`
    alter table notification add constraint notification_event_check
      check (event in ('open', 'resolve'))`.execute(db)
  await sql`drop table daily_summary`.execute(db)
  await sql`
    alter table organization_settings
      drop column summary_enabled,
      drop column summary_hour,
      drop column summary_channel_ids`.execute(db)
}
