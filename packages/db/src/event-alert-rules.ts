import type { AlertLevel } from './schema'
import type { SegmentFilter } from './segments'

/**
 * Event alerts: a fixed limit on one event of a product, filtered by its
 * properties. "call_tool_used with outcome = failed, at least 1 in 60 min"
 * opens an emergency; "payment_received, fewer than 1 in 6 h" too. Each
 * product crosses it on its own, so an alert for every product opens one
 * emergency per product, never one for all.
 */

export const FILTER_OPS = ['is', 'is_not', 'contains', 'exists', 'missing', 'gt', 'lt'] as const
export type FilterOp = (typeof FILTER_OPS)[number]

/** One condition on a property of the event. `value` is ignored by exists and missing. */
export interface EventFilter {
  property: string
  op: FilterOp
  value: string
}

export type Measure = 'count' | 'sum'
export type Comparison = 'at_least' | 'fewer_than'

export interface EventAlert {
  id: string
  orgId: string
  /** Null: every product, each on its own. */
  projectId: string | null
  name: string
  event: string
  filters: EventFilter[]
  measure: Measure
  /** The number property summed when `measure` is sum. */
  measureProperty: string | null
  comparison: Comparison
  threshold: number
  windowMinutes: number
  level: AlertLevel
  enabled: boolean
  enabledSince: Date
  /** Only the people of this segment of the alert's product (null or left out: everyone). */
  segmentId?: string | null
  /** The segment's rule, when the alert has one. */
  segment?: SegmentFilter | null
}

export type EventAlertInput = Omit<EventAlert, 'id' | 'orgId' | 'enabledSince' | 'segment'>

/** The longest window: a day. A longer limit belongs to a report, not an alert. */
export const MAX_WINDOW_MINUTES = 1440
export const MAX_FILTERS = 10
/** "Fewer than" for every product looks only at products that sent the event in these days. */
export const FEWER_THAN_SEEN_DAYS = 7

const PROPERTY = /^[^\s].{0,199}$/

/** The filters as stored, keeping only well-formed ones. */
export function filtersOf(value: unknown): EventFilter[] {
  const list = typeof value === 'string' ? safeJson(value) : value
  if (!Array.isArray(list)) return []
  return list
    .map((f) => ({
      property: typeof f?.property === 'string' ? f.property.trim() : '',
      op: FILTER_OPS.includes(f?.op) ? (f.op as FilterOp) : 'is',
      value: typeof f?.value === 'string' ? f.value : String(f?.value ?? ''),
    }))
    .filter((f) => PROPERTY.test(f.property))
    .slice(0, MAX_FILTERS)
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** What is wrong with an alert before it is saved, or null. The words are for the person. */
export function checkEventAlert(input: EventAlertInput): string | null {
  if (!input.name.trim()) return 'name'
  if (!PROPERTY.test(input.event)) return 'event'
  if (!Number.isFinite(input.threshold) || input.threshold < 0) return 'threshold'
  if (input.comparison === 'fewer_than' && input.threshold <= 0) return 'threshold'
  if (
    !Number.isInteger(input.windowMinutes) ||
    input.windowMinutes < 1 ||
    input.windowMinutes > MAX_WINDOW_MINUTES
  )
    return 'window'
  if (input.measure === 'sum' && !PROPERTY.test(input.measureProperty ?? '')) return 'measure'
  for (const f of input.filters) {
    if ((f.op === 'gt' || f.op === 'lt') && !Number.isFinite(Number(f.value))) return 'filter'
  }
  return null
}

/** Whether the value crosses the limit. */
export function crosses(alert: Pick<EventAlert, 'comparison' | 'threshold'>, value: number) {
  return alert.comparison === 'at_least' ? value >= alert.threshold : value < alert.threshold
}
