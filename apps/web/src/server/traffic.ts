import {
  getOrganizationSettings,
  listOpenIncidents,
  listOrgAreas,
  listProjects,
  listTrafficSources,
  onlineNow,
  type TrafficDimension,
  type TrafficFilter,
  type TrafficList,
  type TrafficPoint,
  type TrafficScope,
  type TrafficSummary,
  trafficLists,
  trafficReturning,
  trafficTotalsAndSeries,
} from '@octadash/db'
import type { PeriodChoice } from '@/lib/period'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

type Project = Awaited<ReturnType<typeof listProjects>>[number]
type Source = Awaited<ReturnType<typeof listTrafficSources>>[number]

/** The lists of the page, each card with its tabs. */
export const TRAFFIC_CARDS = {
  sources: ['channel', 'source', 'campaign'],
  pages: ['page', 'entry'],
  places: ['country'],
  devices: ['device', 'browser', 'os', 'screen'],
} as const satisfies Record<string, readonly TrafficDimension[]>

/** Rows each list shows before "Details". */
export const LIST_ROWS = 6

export interface TrafficTotals extends TrafficSummary {
  /** Share of returning visitors, when some source in scope counts them. */
  returning: number | null
}

export interface TrafficData {
  period: TrafficPeriod
  timeZone: string
  /** Products in scope. */
  projects: Project[]
  /** Products in scope that do not use Traffic: not set up and no page views. */
  without: Project[]
  sources: Source[]
  /** Sources in scope that count returning visitors. */
  counting: number
  totals: TrafficTotals
  previous: TrafficTotals
  series: TrafficPoint[]
  previousSeries: TrafficPoint[]
  online: number
  lists: Partial<Record<TrafficDimension, TrafficList>>
  /** False when ClickHouse did not answer: the page says numbers are missing. */
  complete: boolean
  /** Open "Page views dropped" signals of the products in scope. */
  signals: {
    id: string
    href: string
    product: string
    count: number
    expected: number
    percent: number
  }[]
}

/**
 * Everything the Traffic page shows, for every product (`projectIds` null), a
 * group or one product, with the filters someone clicked. Every number leaves
 * bots out; how many were left out is shown.
 */
export async function loadTraffic(
  orgId: string,
  projectIds: string[] | null,
  choice: PeriodChoice,
  filters: TrafficFilter[],
  now = new Date(),
): Promise<TrafficData> {
  const { db, clickhouse } = services()
  const [settings, allProjects, allSources, areas, incidents] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listTrafficSources(db, orgId),
    listOrgAreas(db, orgId),
    listOpenIncidents(db, orgId),
  ])
  const timeZone = settings.timeZone
  const period = trafficPeriod(choice, now, timeZone)
  const keep = (id: string) => projectIds === null || projectIds.includes(id)
  const projects = allProjects.filter((p) => keep(p.id))
  const sources = allSources.filter((s) => keep(s.project_id))
  const counting = sources.filter((s) => s.visitor_mode === 'persistent').map((s) => s.id)
  const scope: TrafficScope = {
    orgId,
    projectIds: projects.map((p) => p.id),
    from: period.from,
    to: period.to,
    timeZone,
    filters,
  }
  const previousScope = { ...scope, ...period.previous }

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const empty: TrafficSummary = { pageviews: 0, visitors: 0, bots: 0 }
  const several = projects.length > 1
  const dimensions: TrafficDimension[] = [
    ...(several ? (['product'] as const) : []),
    ...(!several && sources.length > 1 ? (['origin'] as const) : []),
    ...Object.values(TRAFFIC_CARDS).flat(),
  ]

  const none = { summary: empty, series: [] }
  const [current, previous, returning, returningBefore, online, lists] = await Promise.all([
    safe(() => trafficTotalsAndSeries(clickhouse, scope, period.bucket), none),
    safe(() => trafficTotalsAndSeries(clickhouse, previousScope, period.bucket), none),
    safe(() => trafficReturning(clickhouse, scope, counting), null),
    safe(() => trafficReturning(clickhouse, previousScope, counting), null),
    safe(() => onlineNow(clickhouse, scope, now), 0),
    safe(
      () =>
        trafficLists(
          clickhouse,
          scope,
          Object.fromEntries(
            dimensions.map((dimension) => [
              dimension,
              dimension === 'product'
                ? projects.length
                : dimension === 'origin'
                  ? sources.length
                  : LIST_ROWS,
            ]),
          ),
          several,
        ),
      {},
    ),
  ])

  const share = (r: { visitors: number; returning: number } | null) =>
    r && r.visitors > 0 ? r.returning / r.visitors : null
  const sending = new Set((lists.product?.rows ?? []).map((r) => r.value))
  const without = several
    ? projects.filter(
        (p) =>
          !sending.has(p.id) &&
          areas.get(p.id)?.get('traffic') !== 'set_up' &&
          !sources.some((s) => s.project_id === p.id),
      )
    : []

  return {
    period,
    timeZone,
    projects,
    without,
    sources,
    counting: counting.length,
    totals: { ...current.summary, returning: share(returning) },
    previous: { ...previous.summary, returning: share(returningBefore) },
    series: current.series,
    previousSeries: previous.series,
    online,
    lists,
    complete,
    signals: incidents
      .filter((i) => i.kind === 'pageviews_dropped' && keep(i.project_id))
      .map((i) => {
        const d = (i.data ?? {}) as Record<string, unknown>
        const num = (v: unknown) => (typeof v === 'number' ? v : 0)
        return {
          id: i.id,
          href: `/p/${i.project_slug}/emergencies/${i.id}`,
          product: i.project_name,
          count: num(d.count),
          expected: num(d.expected),
          percent: num(d.percent),
        }
      }),
  }
}
