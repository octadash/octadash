import { loadCostsWith } from '@octadash/costs/load'
import { services } from './context'

/** The costs live in @octadash/costs, which the worker reads too (budget alerts). */
export * from '@octadash/costs/load'

/** Costs with the panel's own database clients. */
export function loadCosts(
  ...args: Parameters<typeof loadCostsWith> extends [unknown, ...infer R] ? R : never
) {
  return loadCostsWith(services(), ...args)
}
