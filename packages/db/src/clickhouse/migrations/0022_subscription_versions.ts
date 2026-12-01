import type { ClickHouseMigration } from '../migrate'

/**
 * `subscription_versions`: each price and state a subscription had, from the
 * moment Octadash saw it (a webhook's arrival, a sync), so MRR can be split
 * into new, expansion, contraction and churn. `subscriptions` keeps only the
 * latest. Subscriptions from before this migration get one version from their
 * start, with today's price: their history before it is not known.
 * `end_reason` says why one ended: voluntary (the customer canceled),
 * involuntary (a payment failed) or empty when the gateway did not say.
 */
export const migration: ClickHouseMigration = {
  name: '0022_subscription_versions',
  statements: [
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS end_reason LowCardinality(String) DEFAULT ''`,
    `CREATE TABLE IF NOT EXISTS subscription_versions (
      org_id UUID,
      project_id UUID,
      connection_id UUID,
      gateway LowCardinality(String),
      id String,
      valid_from DateTime64(3, 'UTC'),
      status LowCardinality(String),
      mrr Int64,
      currency LowCardinality(String)
    )
    ENGINE = ReplacingMergeTree
    ORDER BY (org_id, connection_id, id, valid_from)`,
    `INSERT INTO subscription_versions
      SELECT org_id, project_id, connection_id, gateway, id, started_at, status, mrr, currency
      FROM subscriptions FINAL
      WHERE (org_id, connection_id, id) NOT IN (
        SELECT org_id, connection_id, id FROM subscription_versions
      )`,
  ],
}
