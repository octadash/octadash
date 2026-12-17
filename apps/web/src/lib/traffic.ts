import type { Bucket, TrafficDimension, TrafficFilter } from '@octadash/db'
import {
  type PeriodChoice,
  type Preset,
  type Range,
  resolveChoice,
  setChoice,
  startOfDay,
} from './period'

/**
 * The Traffic page, as closed in the Traffic canvas: its periods, the filters
 * people add by clicking rows (kept in the address, so a filtered page can be
 * shared), and the numbers on top that switch the chart.
 */

export const TRAFFIC_DEFAULT: Preset = '30d'

/** A resolved period with the buckets of its big chart. */
export type TrafficPeriod = Range & { bucket: Bucket }

export { startOfDay }

/** The period ending now (or at the end of a chosen range) and the same length right before it. */
export function trafficPeriod(choice: PeriodChoice, now: Date, timeZone: string): TrafficPeriod {
  const range = resolveChoice(choice, now, timeZone)
  return { ...range, bucket: range.chart }
}

/** The dimensions a row can filter by, in the order the page shows them. */
export const FILTER_DIMENSIONS = [
  'product',
  'origin',
  'channel',
  'source',
  'campaign',
  'page',
  'entry',
  'exit',
  'country',
  'device',
  'browser',
  'os',
  'screen',
] as const satisfies readonly TrafficDimension[]

const MAX_FILTERS = 6

/** `?f=source:google&f=country:BR` to filters. Unknown dimensions and repeats are dropped. */
export function parseFilters(value: string | string[] | undefined): TrafficFilter[] {
  const list = Array.isArray(value) ? value : value ? [value] : []
  const filters: TrafficFilter[] = []
  for (const item of list) {
    const at = item.indexOf(':')
    if (at < 1) continue
    const dimension = item.slice(0, at) as TrafficFilter['dimension']
    const filterValue = item.slice(at + 1).slice(0, 500)
    if (!(FILTER_DIMENSIONS as readonly string[]).includes(dimension) && dimension !== 'goal') {
      continue
    }
    if (filters.some((f) => f.dimension === dimension)) continue
    filters.push({ dimension, value: filterValue })
    if (filters.length === MAX_FILTERS) break
  }
  return filters
}

export const TRAFFIC_METRICS = ['visitors', 'pageviews', 'perVisitor'] as const
export type TrafficMetric = (typeof TRAFFIC_METRICS)[number]

export function parseMetric(value: string | string[] | undefined): TrafficMetric {
  return TRAFFIC_METRICS.find((m) => m === value) ?? 'visitors'
}

export interface TrafficState {
  period: PeriodChoice
  metric: TrafficMetric
  filters: TrafficFilter[]
}

/** The page's address with one thing changed: a filter added or removed, the period, the metric. */
export function trafficHref(path: string, state: TrafficState, change: Partial<TrafficState>) {
  const next = { ...state, ...change }
  const params = new URLSearchParams()
  setChoice(params, next.period, TRAFFIC_DEFAULT)
  if (next.metric !== 'visitors') params.set('metric', next.metric)
  for (const f of next.filters) params.append('f', `${f.dimension}:${f.value}`)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/** Filters with these added (a row of a page adds its product too); one per dimension. */
export function withFilters(filters: TrafficFilter[], added: TrafficFilter[]) {
  const dims = new Set(added.map((f) => f.dimension))
  return [...filters.filter((f) => !dims.has(f.dimension)), ...added]
}

/** A flag from a country code: two regional indicator letters. Empty for unknown codes. */
export function flagOf(code: string) {
  if (!/^[A-Z]{2}$/.test(code)) return ''
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}

/** Share of a total, as a whole percent that never shows 0 for something that is there. */
export function shareOf(value: number, total: number) {
  if (total <= 0 || value <= 0) return 0
  return Math.max(1, Math.round((value / total) * 100))
}

/** Time on page as people read it: "45 s", "1 min 12 s". */
export function pageTime(locale: string, seconds: number) {
  const unit = (value: number, u: 'second' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'short' }).format(value)
  const whole = Math.max(1, Math.round(seconds))
  if (whole < 60) return unit(whole, 'second')
  const rest = whole % 60
  const minutes = Math.floor(whole / 60)
  return rest > 0 ? `${unit(minutes, 'minute')} ${unit(rest, 'second')}` : unit(minutes, 'minute')
}
