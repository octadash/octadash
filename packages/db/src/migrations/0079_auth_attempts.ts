import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `auth_attempt`: failed sign-in steps per key (a hash of the email for the
 * password, of the user for the two-step code), so a guesser is stopped
 * after a few tries on every web instance alike. `failures` counts the
 * failures since `first_failed_at` (a window); `locked_until` is set when
 * they reach the limit. A success deletes the row.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table auth_attempt (
      key text primary key,
      failures integer not null default 0,
      first_failed_at timestamptz not null,
      locked_until timestamptz
    )`.execute(db)
}
