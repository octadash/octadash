import { type PeriodChoice, type Preset, parseChoice, setChoice } from './period'
import { sourceParam } from './source-scope'

/**
 * The Product usage pages, as closed in the Product usage canvas: Traffic's
 * periods, the number that switches the chart, the event search and how many
 * events the list shows, all kept in the address.
 */

export const USAGE_DEFAULT: Preset = '7d'

export const USAGE_METRICS = ['active', 'signups', 'keyEvents'] as const
export type UsageMetric = (typeof USAGE_METRICS)[number]

/** Events the list shows at first, and how many more "Show more" adds. */
export const EVENTS_PAGE = 25

export interface UsageState {
  period: PeriodChoice
  metric: UsageMetric
  /** Part of an event name, from the search box. */
  q: string
  show: number
  /** One source of the scope, or every source (null). */
  source: string | null
  /**
   * Only actions with this `client` (web, ios, api...), '' for those that do
   * not say, or every client (null). In the address, '-' is "not said".
   */
  client: string | null
  /** Only the people of this segment of the product (its id), or everyone (null). */
  segment: string | null
}

/** `client` in the address: a value as the ingest keeps it, '-' for "not said". */
export function clientParam(value: string | undefined): string | null {
  if (value === '-') return ''
  return value && /^[a-z0-9][a-z0-9.-]{0,31}$/.test(value) ? value : null
}

/** A segment id in the address; anything else is everyone. */
export function segmentParam(value: string | undefined): string | null {
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value.toLowerCase() : null
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function parseUsageState(search: Record<string, string | string[] | undefined>): UsageState {
  const metric = one(search.metric)
  const show = Number(one(search.show))
  return {
    period: parseChoice(search, USAGE_DEFAULT),
    metric: USAGE_METRICS.find((m) => m === metric) ?? 'active',
    q: (one(search.q) ?? '').trim().slice(0, 100),
    show: Number.isInteger(show) && show > 0 ? Math.min(show, 200) : EVENTS_PAGE,
    source: sourceParam(search.source),
    client: clientParam(one(search.client)),
    segment: segmentParam(one(search.segment)),
  }
}

/** The address of the page with some of its state changed; defaults stay out of it. */
export function usageHref(path: string, state: UsageState, change: Partial<UsageState>): string {
  const next = { ...state, ...change }
  const params = new URLSearchParams()
  setChoice(params, next.period, USAGE_DEFAULT)
  if (next.metric !== 'active') params.set('metric', next.metric)
  if (next.q) params.set('q', next.q)
  if (next.show !== EVENTS_PAGE) params.set('show', String(next.show))
  if (next.source) params.set('source', next.source)
  if (next.client !== null) params.set('client', next.client || '-')
  if (next.segment) params.set('segment', next.segment)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

const DAY = 86_400_000

/**
 * The earlier periods that say what is normal for an event: the same stretch
 * one to four weeks before (so a Monday is read against Mondays), or the four
 * periods before for a month.
 */
export function normalWindows(period: { from: Date; to: Date }): { from: Date; to: Date }[] {
  const length = period.to.getTime() - period.from.getTime()
  const step = Math.max(7 * DAY, Math.ceil(length / (7 * DAY)) * 7 * DAY)
  return [1, 2, 3, 4].map((k) => ({
    from: new Date(period.from.getTime() - k * step),
    to: new Date(period.to.getTime() - k * step),
  }))
}

export type NormalStatus = 'expected' | 'below' | 'above' | 'new' | 'few' | 'stopped'

export interface Normal {
  status: NormalStatus
  /** How far from expected, in percent, for below and above. */
  percent: number
  expected: number
}

/** Under this many expected and seen, a change says nothing. */
const FEW = 5

/**
 * "Normal?" for one event: its count against the mean of the earlier
 * periods. More than 30% under or 50% over is out of normal. A key event with
 * an open "Key event stopped" reads as stopped whatever the numbers say.
 */
export function normalOf(count: number, baseline: number[], stopped = false): Normal {
  const expected = baseline.length > 0 ? baseline.reduce((a, b) => a + b, 0) / baseline.length : 0
  if (stopped) return { status: 'stopped', percent: 100, expected }
  if (expected === 0) return { status: count > 0 ? 'new' : 'few', percent: 0, expected }
  if (expected < FEW && count < FEW) return { status: 'few', percent: 0, expected }
  const ratio = count / expected
  const percent = Math.round(Math.abs(ratio - 1) * 100)
  if (ratio < 0.7) return { status: 'below', percent, expected }
  if (ratio > 1.5) return { status: 'above', percent, expected }
  return { status: 'expected', percent, expected }
}

/** Steps of a funnel as typed, one per line or comma: trimmed, no blanks, at most 8. */
export function parseSteps(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((s) => s.slice(0, 200))
}
