import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The event a product sends when a login fails (null: none chosen yet), so
 * Security can count failed logins and raise a signal on a spike. Octadash
 * never guesses it from the event names.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column login_failed_event text`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column login_failed_event`.execute(db)
}
