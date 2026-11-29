import {
  type Comparison,
  type EventAlert,
  type EventAlertInput,
  type EventFilter,
  FILTER_OPS,
  filtersOf,
  type Measure,
} from '@octadash/db/event-alert-rules'

/** The windows the panel offers, in minutes: from 5 minutes to a day. */
export const ALERT_WINDOWS = [5, 15, 30, 60, 180, 360, 720, 1440] as const

export type { EventFilter }
export { FILTER_OPS }

/** Ops that compare with a value; exists and missing take none. */
export const OPS_WITH_VALUE = new Set(['is', 'is_not', 'contains', 'gt', 'lt'])

/** An alert from what a form or an MCP call sent. Checked afterwards by checkEventAlert. */
export function eventAlertInputOf(
  raw: {
    name?: unknown
    event?: unknown
    filters?: unknown
    measure?: unknown
    measureProperty?: unknown
    comparison?: unknown
    threshold?: unknown
    windowMinutes?: unknown
    level?: unknown
    enabled?: unknown
  },
  projectId: string | null,
): EventAlertInput {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const measure: Measure = raw.measure === 'sum' ? 'sum' : 'count'
  const comparison: Comparison = raw.comparison === 'fewer_than' ? 'fewer_than' : 'at_least'
  return {
    projectId,
    name: text(raw.name).slice(0, 80),
    event: text(raw.event).slice(0, 200),
    filters: filtersOf(raw.filters),
    measure,
    measureProperty: measure === 'sum' ? text(raw.measureProperty).slice(0, 200) : null,
    comparison,
    threshold: Number(raw.threshold),
    windowMinutes: Number(raw.windowMinutes),
    level: raw.level === 'signal' ? 'signal' : 'emergency',
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
  }
}

/** The alert as the panel's form takes it back. */
export function formValueOf(alert: EventAlert) {
  return {
    id: alert.id,
    name: alert.name,
    event: alert.event,
    filters: alert.filters,
    measure: alert.measure,
    measureProperty: alert.measureProperty ?? '',
    comparison: alert.comparison,
    threshold: alert.threshold,
    windowMinutes: alert.windowMinutes,
    level: alert.level,
    enabled: alert.enabled,
    everyProduct: alert.projectId === null,
  }
}

export type EventAlertFormValue = ReturnType<typeof formValueOf>
