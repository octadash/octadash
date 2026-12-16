import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * A chat message with "I'm on it" and "Resolved" follows its emergency: the
 * notification keeps the chat's own id for the message (`chat_ref`), the
 * message as it was sent (`chat_message`), and what it shows now
 * (`chat_state`). `chat_over` is set once it shows the end, so the worker
 * stops looking at it.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table notification
      add column chat_ref text check (length(chat_ref) <= 200),
      add column chat_message jsonb,
      add column chat_state text,
      add column chat_over boolean not null default false`.execute(db)
  await sql`
    create index notification_chat_open on notification (sent_at)
      where chat_ref is not null and not chat_over`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop index notification_chat_open`.execute(db)
  await sql`
    alter table notification
      drop column chat_ref,
      drop column chat_message,
      drop column chat_state,
      drop column chat_over`.execute(db)
}
