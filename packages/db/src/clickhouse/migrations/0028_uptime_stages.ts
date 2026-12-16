import type { ClickHouseMigration } from '../migrate'

/**
 * Where a check's time went: DNS, connection, TLS handshake and the wait for
 * the first byte, summed over its redirects. Null when the stage did not
 * happen (an IP address, plain http) or was not measured (a probe, a port).
 */
export const migration: ClickHouseMigration = {
  name: '0028_uptime_stages',
  statements: [
    `ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS dns_ms Nullable(UInt32)`,
    `ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS connect_ms Nullable(UInt32)`,
    `ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS tls_ms Nullable(UInt32)`,
    `ALTER TABLE uptime_checks ADD COLUMN IF NOT EXISTS first_byte_ms Nullable(UInt32)`,
  ],
}
