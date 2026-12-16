import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Notifications chosen per person. `person_notification` keeps, for one person
 * in one organization, which products they hear about (null: all of them)
 * and, per topic (emergency, signal, notice, summary, mention, page), where
 * it reaches them: `email` (their account's address, through the
 * organization's e-mail channel) or the id of one of their own channels.
 * `channel.user_id` marks a channel as someone's own (their Telegram, their
 * webhook): it is not a team channel and receives only what they chose.
 * `notification.user_id` says who a message was for, when it was personal.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table person_notification (
      org_id uuid not null,
      user_id uuid not null,
      project_ids uuid[],
      routes jsonb not null default '{}',
      updated_at timestamptz not null default now(),
      primary key (org_id, user_id)
    )`.execute(db)
  await sql`alter table channel add column user_id uuid`.execute(db)
  await sql`create index channel_user on channel (org_id, user_id) where user_id is not null`.execute(
    db,
  )
  await sql`alter table notification add column user_id uuid`.execute(db)
  await sql`alter table notification drop constraint notification_event_check`.execute(db)
  await sql`
    alter table notification add constraint notification_event_check
    check (event in ('open', 'resolve', 'summary', 'mention', 'page'))`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from notification where event in ('mention', 'page')`.execute(db)
  await sql`alter table notification drop constraint notification_event_check`.execute(db)
  await sql`
    alter table notification add constraint notification_event_check
    check (event in ('open', 'resolve', 'summary'))`.execute(db)
  await sql`alter table notification drop column user_id`.execute(db)
  await sql`delete from channel where user_id is not null`.execute(db)
  await sql`alter table channel drop column user_id`.execute(db)
  await sql`drop table person_notification`.execute(db)
}
