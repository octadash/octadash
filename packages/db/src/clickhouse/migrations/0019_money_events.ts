import type { ClickHouseMigration } from '../migrate'

/**
 * Every webhook a payment gateway sent, as it arrived, once its signature or
 * token checked out. Kept for good: a gateway whose API cannot list past
 * payments (RevenueCat) is read again from these when a product's rule
 * changes, and for the others it is the record of what arrived. A retry of
 * the same event (same id) replaces it. `facts` holds what Octadash learned
 * when it arrived (a subscription's start asked from the gateway), so reading
 * again needs no new calls.
 */
export const migration: ClickHouseMigration = {
  name: '0019_money_events',
  statements: [
    `CREATE TABLE IF NOT EXISTS money_events (
      org_id UUID,
      connection_id UUID,
      gateway LowCardinality(String),
      id String,
      received_at DateTime64(3, 'UTC'),
      body String CODEC(ZSTD(3)),
      facts String
    )
    ENGINE = ReplacingMergeTree(received_at)
    ORDER BY (org_id, connection_id, id)`,
  ],
}
