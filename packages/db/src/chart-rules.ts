import { type EventFilter, filtersOf } from './event-alert-rules'
import { METRIC_AGGS, type MetricAgg } from './metric-rules'

/**
 * Saved charts, the rules any side can read (panel forms, the MCP server): a
 * line, bars or one number over one event or one metric of a product. Only
 * Octadash's own data and these measures: no free query, no dashboard
 * builder.
 */

export const CHART_SOURCES = ['event', 'metric'] as const
export type ChartSource = (typeof CHART_SOURCES)[number]

export const EVENT_MEASURES = ['count', 'people', 'sum'] as const
export type EventMeasure = (typeof EVENT_MEASURES)[number]
export type ChartMeasure = EventMeasure | MetricAgg

export const CHART_DISPLAYS = ['line', 'bar', 'number'] as const
export type ChartDisplay = (typeof CHART_DISPLAYS)[number]

export const CHART_PERIODS = ['today', '24h', '7d', '30d', 'month'] as const
export type ChartPeriod = (typeof CHART_PERIODS)[number]

/** Charts one product keeps: enough for a team, few enough to read. */
export const MAX_CHARTS = 30

export interface SavedChart {
  id: string
  orgId: string
  projectId: string
  name: string
  source: ChartSource
  /** The event's or the metric's name. */
  subject: string
  measure: ChartMeasure
  /** The number property a `sum` adds up; null otherwise. */
  property: string | null
  filters: EventFilter[]
  /** The property (event) or attribute (metric) it is split by, one line per value. */
  by: string | null
  display: ChartDisplay
  period: ChartPeriod
  onOverview: boolean
  onTv: boolean
  position: number
  createdBy: string
  updatedAt: Date
}

export type ChartInput = Pick<
  SavedChart,
  | 'name'
  | 'source'
  | 'subject'
  | 'measure'
  | 'property'
  | 'filters'
  | 'by'
  | 'display'
  | 'period'
  | 'onOverview'
  | 'onTv'
>

const NAME = /^[^\s].{0,199}$/
const text = (value: unknown, max = 200) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''
const pick = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : fallback
const yes = (value: unknown) => value === true || value === 'on' || value === 'true'

/** A chart from what a form or an MCP call sent. Checked afterwards by checkChart. */
export function chartInputOf(raw: Record<string, unknown>): ChartInput {
  const source = pick(CHART_SOURCES, raw.source, 'event')
  const measure =
    source === 'event'
      ? pick<ChartMeasure>(EVENT_MEASURES, raw.measure, 'count')
      : pick<ChartMeasure>(METRIC_AGGS, raw.measure, 'avg')
  const by = text(raw.by)
  const property = text(raw.property)
  return {
    name: text(raw.name, 80),
    source,
    subject: text(raw.subject),
    measure,
    property: measure === 'sum' ? property || null : null,
    filters: filtersOf(raw.filters),
    by: by || null,
    display: pick(CHART_DISPLAYS, raw.display, 'line'),
    period: pick(CHART_PERIODS, raw.period, '7d'),
    onOverview: yes(raw.onOverview),
    onTv: yes(raw.onTv),
  }
}

/** What is wrong with a chart before it is saved, or null. */
export function checkChart(
  input: ChartInput,
): 'name' | 'subject' | 'measure' | 'property' | 'filter' | null {
  if (!input.name) return 'name'
  if (!NAME.test(input.subject)) return 'subject'
  const measures: readonly string[] = input.source === 'event' ? EVENT_MEASURES : METRIC_AGGS
  if (!measures.includes(input.measure)) return 'measure'
  if (input.measure === 'sum' && !NAME.test(input.property ?? '')) return 'property'
  for (const f of input.filters) {
    if ((f.op === 'gt' || f.op === 'lt') && !Number.isFinite(Number(f.value))) return 'filter'
  }
  return null
}
