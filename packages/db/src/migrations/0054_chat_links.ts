import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `chat_link`: a person of a chat (Slack, Discord, Telegram) linked to a
 * member of the organization, so "I'm on it" and "Resolved" pressed in a
 * message are the same action as in the panel, by that member. Made the first
 * time the person presses a button, through a link only they see. The chat's
 * own id is stable; its name is kept as it was then, to show on the profile.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table chat_link (
      id uuid primary key,
      org_id uuid not null,
      integration text not null,
      external_id text not null check (length(external_id) between 1 and 200),
      external_name text not null check (length(external_name) between 1 and 200),
      user_id uuid not null,
      created_at timestamptz not null default now(),
      unique (org_id, integration, external_id)
    )`.execute(db)
  await sql`create index chat_link_user on chat_link (user_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table chat_link`.execute(db)
}
