import {
  type ChartInput,
  checkChart,
  createChart,
  deleteChart,
  eventChart,
  getChart,
  getOrganizationSettings,
  listCharts,
  type MetricAgg,
  metricCatalog,
  metricSeries,
  metricStep,
  metricValues,
  type SavedChart,
  updateChart,
} from '@octadash/db'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

/** One line of a saved chart, ready to draw; `label` is null for "missing" and "other" says so. */
export interface ChartLine {
  /** The value it is split by; undefined without a split, null where the property is missing. */
  value: string | null | undefined
  other?: true
  points: { at: string; value: number }[]
}

export interface ChartData {
  chart: SavedChart
  period: TrafficPeriod
  timeZone: string
  /** The measure over the whole period: the number of a "number" chart. */
  total: number | null
  lines: ChartLine[]
  /** The metric's unit, empty for events. */
  unit: string
  /** False when a query failed: the chart may be short. */
  complete: boolean
}

/** Reads what one saved chart shows, for its own period ending now. */
export async function chartData(
  chart: SavedChart,
  timeZone: string,
  now = new Date(),
): Promise<ChartData> {
  const { clickhouse } = services()
  const period = trafficPeriod({ id: chart.period }, now, timeZone)
  const base = { chart, period, timeZone, total: null, lines: [], unit: '', complete: true }
  try {
    if (chart.source === 'event') {
      const data = await eventChart(
        clickhouse,
        {
          orgId: chart.orgId,
          projectIds: [chart.projectId],
          from: period.from,
          to: period.to,
          timeZone,
        },
        {
          event: chart.subject,
          filters: chart.filters,
          by: chart.by,
          measure: chart.measure === 'people' || chart.measure === 'sum' ? chart.measure : 'count',
          property: chart.property,
        },
        // Bars by the hour over a week are too thin to read: a day each.
        chart.display === 'bar' && period.to.getTime() - period.from.getTime() > 2 * 86_400_000
          ? 'day'
          : period.bucket,
      )
      return {
        ...base,
        total: data.total,
        lines: data.lines.map((l) => ({
          value: l.value,
          ...(l.other ? { other: true as const } : {}),
          points: l.points.map((p) => ({ at: p.at.toISOString(), value: p.value })),
        })),
      }
    }
    const scope = {
      orgId: chart.orgId,
      projectIds: [chart.projectId],
      from: period.from,
      to: period.to,
    }
    const metric = { name: chart.subject, filters: chart.filters }
    const agg = chart.measure as MetricAgg
    const [points, totals, catalog] = await Promise.all([
      chart.display === 'number'
        ? Promise.resolve([])
        : metricSeries(
            clickhouse,
            scope,
            metric,
            agg,
            metricStep(period.from, period.to),
            chart.by,
          ),
      chart.display === 'number'
        ? metricValues(clickhouse, scope, metric, agg)
        : Promise.resolve([]),
      metricCatalog(clickhouse, scope),
    ])
    const groups = new Map<string, { at: string; value: number }[]>()
    for (const p of points) {
      const list = groups.get(p.group) ?? []
      list.push({ at: p.at.toISOString(), value: p.value })
      groups.set(p.group, list)
    }
    return {
      ...base,
      total: totals[0]?.value ?? null,
      unit: catalog.find((m) => m.name === chart.subject)?.unit ?? '',
      lines: [...groups].map(([group, list]) => ({
        value: chart.by ? group : undefined,
        points: list,
      })),
    }
  } catch {
    return { ...base, complete: false }
  }
}

/** The charts of these products with what each shows, in order; `where` keeps only those asked on the Overview or the TV. */
export async function loadCharts(
  orgId: string,
  projectIds: string[],
  where: { overview?: boolean; tv?: boolean } = {},
): Promise<ChartData[]> {
  const { db } = services()
  const [charts, settings] = await Promise.all([
    listCharts(db, orgId, projectIds, where),
    getOrganizationSettings(db, orgId),
  ])
  const now = new Date()
  return Promise.all(charts.map((c) => chartData(c, settings.timeZone, now)))
}

export type ChartFailure = ReturnType<typeof checkChart> | 'notFound' | 'tooMany'

/** The same failures in words, for the MCP server and the API. */
export const CHART_ERRORS: Record<NonNullable<ChartFailure>, string> = {
  name: 'Give the chart a name.',
  subject: 'Name the event or the metric it reads.',
  measure:
    'That measure does not fit: count, people or sum for an event; a metric reading for a metric.',
  property: 'A sum needs the number property to add up.',
  filter: 'A "more than" or "less than" filter needs a number.',
  notFound: 'No such chart on this product.',
  tooMany: 'This product already has 30 charts: delete one first.',
}

export type ChartResult =
  { ok: true; chart: SavedChart } | { ok: false; error: NonNullable<ChartFailure> }

/** Creates a chart on a product, or changes one (`id`). */
export async function saveChart(
  orgId: string,
  projectId: string,
  input: ChartInput,
  createdBy: string,
  id?: string | null,
): Promise<ChartResult> {
  const error = checkChart(input)
  if (error) return { ok: false, error }
  const { db } = services()
  if (id) {
    const existing = await getChart(db, orgId, id)
    if (!existing || existing.projectId !== projectId) return { ok: false, error: 'notFound' }
    const chart = await updateChart(db, orgId, id, input)
    return chart ? { ok: true, chart } : { ok: false, error: 'notFound' }
  }
  const chart = await createChart(db, orgId, projectId, input, createdBy)
  return chart ? { ok: true, chart } : { ok: false, error: 'tooMany' }
}

export async function removeChart(orgId: string, id: string): Promise<SavedChart | null> {
  const { db } = services()
  const chart = await getChart(db, orgId, id)
  if (!chart) return null
  return (await deleteChart(db, orgId, id)) ? chart : null
}

/** What the MCP server and the API say about a chart and its data. */
export function chartOut(data: ChartData, product?: { slug: string; name: string }) {
  const { chart } = data
  return {
    id: chart.id,
    name: chart.name,
    ...(product ? { product: product.slug } : {}),
    source: chart.source,
    [chart.source === 'event' ? 'event' : 'metric']: chart.subject,
    measure: chart.measure,
    ...(chart.property ? { property: chart.property } : {}),
    filters: chart.filters,
    by: chart.by,
    display: chart.display,
    period: chart.period,
    onOverview: chart.onOverview,
    onTv: chart.onTv,
    from: data.period.from.toISOString(),
    to: data.period.to.toISOString(),
    total: data.total,
    ...(data.unit ? { unit: data.unit } : {}),
    lines: data.lines.map((l) => ({
      value: l.other ? 'other' : l.value === undefined ? chart.subject : l.value,
      points: l.points.map((p) => [p.at, p.value]),
    })),
    ...(data.complete ? {} : { complete: false }),
  }
}

/** The area a saved chart reads: events are Product usage, metrics are Logs. */
export function chartArea(chart: SavedChart): 'usage' | 'logs' {
  return chart.source === 'event' ? 'usage' : 'logs'
}
