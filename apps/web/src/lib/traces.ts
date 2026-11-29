import { choiceEntries, type PeriodChoice, setChoice } from './period'

/** Traces open on the last 24 hours, like Metrics. */
export const TRACES_DEFAULT = '24h' as const

/**
 * What the Traces page shows, from its address: one endpoint (service and
 * name), requests at least `min` ms long, only those that failed, slowest or
 * newest first, and whether health checks are shown.
 */
export interface TracesState {
  service: string | null
  name: string | null
  min: number | null
  errors: boolean
  order: 'slowest' | 'newest'
  health: boolean
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function parseTracesState(
  search: Record<string, string | string[] | undefined>,
): TracesState {
  const service = one(search.service)
  const name = one(search.name)
  const min = Number(one(search.min))
  return {
    service: service !== undefined ? service.slice(0, 100) : null,
    name: name !== undefined ? name.slice(0, 1000) : null,
    min: Number.isFinite(min) && min > 0 ? Math.min(min, 86_400_000) : null,
    errors: one(search.errors) === '1',
    order: one(search.order) === 'newest' ? 'newest' : 'slowest',
    health: one(search.health) === '1',
  }
}

/** The page's address with some of its state changed; defaults stay out of it. */
export function tracesHref(
  path: string,
  choice: PeriodChoice,
  state: TracesState,
  change: Partial<TracesState & { period: PeriodChoice }> = {},
): string {
  const params = new URLSearchParams()
  setChoice(params, change.period ?? choice, TRACES_DEFAULT)
  const next = { ...state, ...change }
  if (next.service !== null) params.set('service', next.service)
  if (next.name !== null) params.set('name', next.name)
  if (next.min) params.set('min', String(next.min))
  if (next.errors) params.set('errors', '1')
  if (next.order !== 'slowest') params.set('order', next.order)
  if (next.health) params.set('health', '1')
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/** Hidden inputs that keep the period and the endpoint when the filter form is sent. */
export function traceFormEntries(choice: PeriodChoice, state: TracesState): [string, string][] {
  const entries = choiceEntries(choice, TRACES_DEFAULT)
  if (state.service !== null) entries.push(['service', state.service])
  if (state.name !== null) entries.push(['name', state.name])
  if (state.health) entries.push(['health', '1'])
  return entries
}

/** "820 ms", "1.4 s", "2 min 5 s": a duration as the page writes it. */
export function formatDuration(ms: number, locale: string): string {
  const n = (value: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)
  if (ms < 1) return `${n(ms, 2)} ms`
  if (ms < 1000) return `${n(ms, ms < 10 ? 1 : 0)} ms`
  if (ms < 60_000) return `${n(ms / 1000, ms < 10_000 ? 2 : 1)} s`
  const minutes = Math.floor(ms / 60_000)
  return `${n(minutes, 0)} min ${n(Math.round((ms % 60_000) / 1000), 0)} s`
}

export interface WaterfallRow<T> {
  span: T
  depth: number
}

/**
 * The spans in the order a waterfall shows them: each parent followed by its
 * children by start time. A span whose parent is not in the trace (cut, or
 * still on its way) starts a tree of its own.
 */
export function waterfall<T extends { spanId: string; parentSpanId: string; offsetMs: number }>(
  spans: T[],
): WaterfallRow<T>[] {
  const ids = new Set(spans.map((s) => s.spanId))
  const children = new Map<string, T[]>()
  const roots: T[] = []
  for (const span of spans) {
    if (span.parentSpanId && ids.has(span.parentSpanId) && span.parentSpanId !== span.spanId) {
      const list = children.get(span.parentSpanId) ?? []
      list.push(span)
      children.set(span.parentSpanId, list)
    } else {
      roots.push(span)
    }
  }
  const byStart = (a: T, b: T) => a.offsetMs - b.offsetMs
  const out: WaterfallRow<T>[] = []
  const seen = new Set<string>()
  const visit = (span: T, depth: number) => {
    if (seen.has(span.spanId)) return
    seen.add(span.spanId)
    out.push({ span, depth })
    for (const child of (children.get(span.spanId) ?? []).sort(byStart)) visit(child, depth + 1)
  }
  for (const root of roots.sort(byStart)) visit(root, 0)
  // Spans caught in a loop of parents still show, at the top level.
  for (const span of spans) if (!seen.has(span.spanId)) visit(span, 0)
  return out
}
