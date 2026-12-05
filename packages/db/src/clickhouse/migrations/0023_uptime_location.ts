import type { ClickHouseMigration } from '../migrate'

/**
 * Where a check ran: empty for this server, a location id for a probe in
 * another place. The uptime bars and percentages read this server's checks;
 * the other places confirm a failure before anyone is told, and show beside it.
 */
export const migration: ClickHouseMigration = {
  name: '0023_uptime_location',
  statements: [
    `ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS location LowCardinality(String) DEFAULT ''`,
  ],
}
