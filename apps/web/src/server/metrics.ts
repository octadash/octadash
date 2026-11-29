import {
  AGGS_BY_KIND,
  getOrganizationSettings,
  type MetricAgg,
  type MetricInfo,
  type MetricPoint,
  metricCatalog,
  metricSeries,
  metricStep,
} from '@octadash/db'
import type { MetricsState } from '@/lib/metric-alerts'
import type { PeriodChoice } from '@/lib/period'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

export interface MetricsData {
  period: TrafficPeriod
  timeZone: string
  metrics: MetricInfo[]
  /** The metric shown, the first one when the address names none. */
  current: MetricInfo | null
  agg: MetricAgg | null
  by: string | null
  step: number
  points: MetricPoint[]
  /** Any metric point in the last 30 days, so an empty period is told apart from nothing sent. */
  anyMetric: boolean
}

/** Metrics of one product in the period, and the chart of the one chosen. */
export async function loadMetrics(
  orgId: string,
  projectId: string,
  choice: PeriodChoice,
  state: MetricsState,
): Promise<MetricsData> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const timeZone = settings.timeZone
  const now = new Date()
  const period = trafficPeriod(choice, now, timeZone)
  const scope = { orgId, projectIds: [projectId], from: period.from, to: period.to }
  const metrics = await metricCatalog(clickhouse, scope).catch(() => [])
  const anyMetric =
    metrics.length > 0 ||
    (
      await metricCatalog(clickhouse, {
        ...scope,
        from: new Date(now.getTime() - 30 * 86_400_000),
        to: now,
      }).catch(() => [])
    ).length > 0
  const current = metrics.find((m) => m.name === state.metric) ?? metrics[0] ?? null
  const choices = current ? AGGS_BY_KIND[current.kind] : []
  const agg = current ? (state.agg && choices.includes(state.agg) ? state.agg : choices[0]) : null
  const by =
    current && state.by && (state.by === 'service' || current.keys.includes(state.by))
      ? state.by
      : null
  const step = metricStep(period.from, period.to)
  const points =
    current && agg
      ? await metricSeries(
          clickhouse,
          scope,
          { name: current.name, filters: [] },
          agg,
          step,
          by,
        ).catch(() => [])
      : []
  return { period, timeZone, metrics, current, agg: agg ?? null, by, step, points, anyMetric }
}
