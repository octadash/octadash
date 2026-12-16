import type { ClickHouseMigration } from '../migrate'

/**
 * What happened to each e-mail the products sent, one row per event and
 * recipient, from the providers' webhooks (Resend, Postmark, Amazon SES).
 * The recipient is kept only as its domain and a hash keyed by the
 * organization; subjects and bounce messages have addresses and document
 * numbers masked. `body` is the webhook as it arrived, with every address
 * masked, on the first row of each webhook. A retry of the same event (same
 * key) replaces it. Kept for good, like the payment webhooks: they are small.
 */
export const migration: ClickHouseMigration = {
  name: '0027_email_events',
  statements: [
    `CREATE TABLE IF NOT EXISTS email_events (
      org_id UUID,
      connection_id UUID,
      provider LowCardinality(String),
      key String,
      message_id String,
      type LowCardinality(String),
      at DateTime64(3, 'UTC'),
      received_at DateTime64(3, 'UTC'),
      sender String,
      from_address String,
      recipient_domain LowCardinality(String),
      recipient_hash String,
      subject String,
      tag LowCardinality(String),
      bounce LowCardinality(String),
      detail String,
      body String CODEC(ZSTD(3))
    )
    ENGINE = ReplacingMergeTree(received_at)
    PARTITION BY toYYYYMM(at)
    ORDER BY (org_id, connection_id, sender, at, key)`,
  ],
}
