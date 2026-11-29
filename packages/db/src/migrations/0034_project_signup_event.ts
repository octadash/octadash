import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The event that means "someone signed up" in one product, when the app names
 * it differently from the names Octadash knows (signed_up, signup...). Null:
 * those known names.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column signup_event text`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column signup_event`.execute(db)
}
