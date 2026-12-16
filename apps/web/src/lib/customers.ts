import { COST_DEFAULT } from './costs'
import { type PeriodChoice, parseChoice, setChoice } from './period'

/** The Accounts list: the period, and every account or only the inactive ones. */
export interface CustomersState {
  period: PeriodChoice
  inactive: boolean
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function parseCustomersState(
  search: Record<string, string | string[] | undefined>,
): CustomersState {
  return {
    period: parseChoice(search, COST_DEFAULT, 'costs'),
    inactive: one(search.show) === 'inactive',
  }
}

export function customersHref(
  path: string,
  state: CustomersState,
  change: Partial<CustomersState> = {},
): string {
  const next = { ...state, ...change }
  const params = new URLSearchParams()
  setChoice(params, next.period, COST_DEFAULT)
  if (next.inactive) params.set('show', 'inactive')
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/** One account's page: `/p/<product>/usage/customers/<account id>`. */
export function customerHref(productSlug: string, account: string, period?: PeriodChoice): string {
  const path = `/p/${productSlug}/usage/customers/${encodeURIComponent(account)}`
  if (!period) return path
  const params = new URLSearchParams()
  setChoice(params, period, COST_DEFAULT)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}
