import type { ClickHouseMigration } from '../migrate'

/**
 * Chargebacks and trials, for Money's "Payments with problems", "Refunds and
 * chargebacks" and "Trials". `payments.dispute`: '' (none), open, won or
 * lost. `subscriptions.trial_end`: when the free trial ends or ended, null
 * without one. Rows written before read as no dispute and no trial until the
 * gateway sends them again or the connection is read again.
 */
export const migration: ClickHouseMigration = {
  name: '0027_disputes_and_trials',
  statements: [
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS dispute LowCardinality(String) DEFAULT ''`,
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_end Nullable(DateTime64(3, 'UTC'))`,
  ],
}
