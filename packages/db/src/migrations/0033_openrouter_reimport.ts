import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * OpenRouter dates its activity rows "2026-11-27 00:00:00", which the first
 * reader did not parse, so every OpenRouter connection imported nothing. Its
 * next read imports the whole history again (the last 30 days OpenRouter
 * keeps); the days it covers are replaced, never added twice.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`update connection set imported_at = null, status = 'importing'
    where integration = 'openrouter'`.execute(db)
}

export async function down(): Promise<void> {
  // Nothing to undo: a later read imports again on its own.
}
