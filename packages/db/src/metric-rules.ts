import type { EventFilter } from './event-alert-rules'
import type { AlertLevel } from './schema'

/**
 * Metrics: what a metric is, how it can be read, and metric alerts (a value
 * above or below a limit over some minutes, per product and, optionally, per
 * group such as each queue). Pure, so the panel's forms can use it.
 */

/** gauge: a level (CPU, queue size); counter: a running total (requests); distribution: a histogram or summary. */
export type MetricKind = 'gauge' | 'counter' | 'distribution'

export const METRIC_AGGS = [
  'avg',
  'min',
  'max',
  'last',
  'increase',
  'rate',
  'dist_avg',
  'count',
] as const
export type MetricAgg = (typeof METRIC_AGGS)[number]

/** The readings that make sense for each kind; the first is the default. */
export const AGGS_BY_KIND: Record<MetricKind, MetricAgg[]> = {
  gauge: ['avg', 'max', 'min', 'last'],
  counter: ['increase', 'rate'],
  distribution: ['dist_avg', 'count'],
}

/** Seconds per chart point for a range: about 120 points, on round steps. */
export function metricStep(from: Date, to: Date): number {
  const steps = [60, 300, 900, 1800, 3600, 10_800, 21_600, 43_200, 86_400]
  const span = Math.max(60, (to.getTime() - from.getTime()) / 1000)
  return steps.find((s) => span / s <= 150) ?? 86_400
}

export type MetricComparison = 'above' | 'below'

export interface MetricAlert {
  id: string
  orgId: string
  /** Null: every product, each on its own. */
  projectId: string | null
  name: string
  metric: string
  /** Conditions on the points' attributes (`service`, `resource.<key>` too). */
  filters: EventFilter[]
  agg: MetricAgg
  /** One emergency per value of this key (each queue, each host); null for one per product. */
  groupBy: string | null
  comparison: MetricComparison
  threshold: number
  windowMinutes: number
  level: AlertLevel
  enabled: boolean
  enabledSince: Date
}

export type MetricAlertInput = Omit<MetricAlert, 'id' | 'orgId' | 'enabledSince'>

export const MAX_METRIC_WINDOW = 1440
const NAME = /^[^\s].{0,199}$/

/** What is wrong with a metric alert before it is saved, or null. */
export function checkMetricAlert(input: MetricAlertInput): string | null {
  if (!input.name.trim()) return 'name'
  if (!NAME.test(input.metric)) return 'metric'
  if (!METRIC_AGGS.includes(input.agg)) return 'agg'
  if (!Number.isFinite(input.threshold)) return 'threshold'
  if (
    !Number.isInteger(input.windowMinutes) ||
    input.windowMinutes < 1 ||
    input.windowMinutes > MAX_METRIC_WINDOW
  )
    return 'window'
  if (input.groupBy !== null && !NAME.test(input.groupBy)) return 'group'
  for (const f of input.filters) {
    if ((f.op === 'gt' || f.op === 'lt') && !Number.isFinite(Number(f.value))) return 'filter'
  }
  return null
}

/** Above is strictly more, below strictly less: a CPU at exactly the limit does not fire. */
export function metricCrosses(alert: Pick<MetricAlert, 'comparison' | 'threshold'>, value: number) {
  return alert.comparison === 'above' ? value > alert.threshold : value < alert.threshold
}
