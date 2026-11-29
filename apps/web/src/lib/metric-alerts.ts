import { filtersOf } from '@octadash/db/event-alert-rules'
import {
  AGGS_BY_KIND,
  METRIC_AGGS,
  type MetricAgg,
  type MetricAlert,
  type MetricAlertInput,
  type MetricKind,
} from '@octadash/db/metric-rules'

export type { MetricAgg, MetricKind }
export { AGGS_BY_KIND, METRIC_AGGS }

/** The Metrics page's state, kept in the address so a chart can be shared. */
export interface MetricsState {
  metric: string | null
  agg: MetricAgg | null
  /** An attribute key to split the chart by, one line per value. */
  by: string | null
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function parseMetricsState(
  search: Record<string, string | string[] | undefined>,
): MetricsState {
  const agg = one(search.agg)
  const metric = (one(search.metric) ?? '').trim().slice(0, 200)
  const by = (one(search.by) ?? '').trim().slice(0, 200)
  return {
    metric: metric || null,
    agg: agg && (METRIC_AGGS as readonly string[]).includes(agg) ? (agg as MetricAgg) : null,
    by: by || null,
  }
}

/** A metric alert from what a form or an MCP call sent. Checked afterwards by checkMetricAlert. */
export function metricAlertInputOf(
  raw: {
    name?: unknown
    metric?: unknown
    filters?: unknown
    agg?: unknown
    groupBy?: unknown
    comparison?: unknown
    threshold?: unknown
    windowMinutes?: unknown
    level?: unknown
    enabled?: unknown
  },
  projectId: string | null,
): MetricAlertInput {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const agg = text(raw.agg)
  return {
    projectId,
    name: text(raw.name).slice(0, 80),
    metric: text(raw.metric).slice(0, 200),
    filters: filtersOf(raw.filters),
    agg: (METRIC_AGGS as readonly string[]).includes(agg) ? (agg as MetricAgg) : 'avg',
    groupBy: text(raw.groupBy).slice(0, 200) || null,
    comparison: raw.comparison === 'below' ? 'below' : 'above',
    threshold: Number(raw.threshold),
    windowMinutes: Number(raw.windowMinutes),
    level: raw.level === 'signal' ? 'signal' : 'emergency',
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
  }
}

export function metricFormValueOf(alert: MetricAlert) {
  return {
    id: alert.id,
    name: alert.name,
    metric: alert.metric,
    filters: alert.filters,
    agg: alert.agg,
    groupBy: alert.groupBy ?? '',
    comparison: alert.comparison,
    threshold: alert.threshold,
    windowMinutes: alert.windowMinutes,
    level: alert.level,
    enabled: alert.enabled,
    everyProduct: alert.projectId === null,
  }
}

export type MetricAlertFormValue = ReturnType<typeof metricFormValueOf>
