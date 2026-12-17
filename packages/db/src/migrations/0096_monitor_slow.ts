import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * A monitor's own "slow" line, in milliseconds: checks that answer but take
 * longer count as slow, and enough of them in a row raise "Monitor slow".
 * Null keeps the board's automatic guess (much slower than usual) and no alert.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table monitor add column slow_ms integer
      check (slow_ms is null or slow_ms between 100 and 60000)`.execute(db)
}
