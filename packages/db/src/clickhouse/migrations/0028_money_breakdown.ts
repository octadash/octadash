import type { ClickHouseMigration } from '../migrate'

/**
 * Revenue by plan, country and channel, and why subscriptions ended.
 * `plan`: the gateway's plan or product id (Asaas: the subscription's
 * description), '' when it has none; a payment without one takes its
 * subscription's. `payments.country`: ISO 3166 code of the buyer, '' when the
 * gateway does not say. `subscriptions.store`: the store a RevenueCat
 * subscription is sold in (app_store, play_store...), '' for the gateway
 * itself. `subscriptions.cancel_reason`: the reason the gateway gives
 * (Stripe's cancellation feedback, RevenueCat's expiration reason), '' when
 * none. Rows written before read as unknown until the gateway sends them
 * again or the connection is read again.
 */
export const migration: ClickHouseMigration = {
  name: '0028_money_breakdown',
  statements: [
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS plan String DEFAULT ''`,
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS country LowCardinality(String) DEFAULT ''`,
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan String DEFAULT ''`,
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS store LowCardinality(String) DEFAULT ''`,
    `ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancel_reason LowCardinality(String) DEFAULT ''`,
  ],
}
