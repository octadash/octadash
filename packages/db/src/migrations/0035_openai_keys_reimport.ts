import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * OpenAI costs are now read per API key too ("project/key" tags), so a
 * product can claim one key of a shared project. Each OpenAI connection
 * imports its history again to have the keys on past days as well; the days
 * it covers are replaced, never added twice, and a product that claimed a
 * project still takes every key in it.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`update connection set imported_at = null, status = 'importing'
    where integration = 'openai'`.execute(db)
}

export async function down(): Promise<void> {
  // Nothing to undo: a later read imports again on its own.
}
