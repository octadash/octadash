import { type EventFilter, filtersOf } from '@octadash/db/event-alert-rules'
import { type PeriodChoice, parseChoice, setChoice } from './period'
import { sourceParam } from './source-scope'
import { USAGE_DEFAULT } from './usage'

/**
 * One event of Product usage, looked at closely: its name, the filters on
 * its properties and the property it is split by, all kept in the address
 * (`fk`, `fo` and `fv` hold each filter's property, op and value, in order).
 */
export interface UsageEventState {
  period: PeriodChoice
  source: string | null
  name: string
  by: string | null
  filters: EventFilter[]
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)
const all = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value : value === undefined ? [] : [value]

export function parseUsageEventState(
  search: Record<string, string | string[] | undefined>,
): UsageEventState {
  const keys = all(search.fk)
  const ops = all(search.fo)
  const values = all(search.fv)
  const by = (one(search.by) ?? '').trim().slice(0, 200)
  return {
    period: parseChoice(search, USAGE_DEFAULT),
    source: sourceParam(search.source),
    name: (one(search.name) ?? '').trim().slice(0, 200),
    by: by || null,
    filters: filtersOf(
      keys.map((property, i) => ({ property, op: ops[i] ?? 'is', value: values[i] ?? '' })),
    ),
  }
}

/** The address of the event's page with some of its state changed; defaults stay out of it. */
export function usageEventHref(
  path: string,
  state: UsageEventState,
  change: Partial<UsageEventState> = {},
): string {
  const next = { ...state, ...change }
  const params = new URLSearchParams()
  params.set('name', next.name)
  setChoice(params, next.period, USAGE_DEFAULT)
  if (next.source) params.set('source', next.source)
  if (next.by) params.set('by', next.by)
  for (const f of next.filters) {
    params.append('fk', f.property)
    params.append('fo', f.op)
    params.append('fv', f.value)
  }
  return `${path}?${params.toString()}`
}
