import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Backups the worker makes on its own, once a day at a chosen local time
 * (until now only a cron or Coolify's Scheduled Tasks ran `octadash backup`):
 * - `backup_schedule`: `{ time: "03:00", timeZone, verify }`; null when off.
 * - `backup_slot`: the scheduled moment the last run was for. A worker claims
 *   a moment by moving it forward, so two workers never both back up.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table octadash_instance add column backup_schedule jsonb`.execute(db)
  await sql`alter table octadash_instance add column backup_slot timestamptz`.execute(db)
}
