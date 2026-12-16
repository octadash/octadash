import type { ClickHouseMigration } from '../migrate'

/**
 * How long a heartbeat's run took, from its `/start` call to the ping or
 * failure that ended it. Kept apart from `duration_ms` (a check's response
 * time) so a backup that runs ten minutes never reads as a slow site.
 */
export const migration: ClickHouseMigration = {
  name: '0026_heartbeat_runs',
  statements: [`ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS run_ms Nullable(UInt32)`],
}
