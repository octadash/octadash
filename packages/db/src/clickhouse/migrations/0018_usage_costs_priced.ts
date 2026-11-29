import type { ClickHouseMigration } from '../migrate'

/**
 * `$cost` events sent without an amount are kept in `usage_costs` too, with
 * `priced` 0 and `amount_micros` 0: the unit price set in Costs (by the person
 * or their AI app) prices them when Costs counts, and a later price can price
 * them again. Rows from before this migration were all sent with an amount.
 */
export const migration: ClickHouseMigration = {
  name: '0018_usage_costs_priced',
  statements: [`ALTER TABLE usage_costs ADD COLUMN IF NOT EXISTS priced UInt8 DEFAULT 1`],
}
