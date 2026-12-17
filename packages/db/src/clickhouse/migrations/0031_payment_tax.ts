import type { ClickHouseMigration } from '../migrate'

/**
 * The tax a customer paid with a payment (Paddle's `totals.tax`, a Stripe
 * invoice's taxes, RevenueCat's `tax_percentage` of the store price). It is
 * collected for the government, so revenue, MRR history, the Result and
 * margins count each payment without it. Null when the gateway did not say
 * (Asaas, rows written before): those count whole, as before.
 */
export const migration: ClickHouseMigration = {
  name: '0031_payment_tax',
  statements: [`ALTER TABLE payments ADD COLUMN IF NOT EXISTS tax Nullable(Int64)`],
}
