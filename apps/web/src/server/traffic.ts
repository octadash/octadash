import {
  type GoalCount,
  getOrganizationSettings,
  goalConversions,
  type ImportedTotals,
  importedCounts,
  importedTotals,
  listConnectionProjects,
  listGoals,
  listOpenIncidents,
  listOrgAreas,
  listProjects,
  listTrafficImports,
  listTrafficSources,
  onlineNow,
  type TrafficDimension,
  type TrafficFilter,
  type TrafficPoint,
  type TrafficRow,
  type TrafficScope,
  type TrafficSummary,
  trafficBreakdown,
  trafficDistinct,
  trafficEngagement,
  trafficReturning,
  trafficSeries,
  trafficSummary,
  usageEvents,
} from '@octadash/db'
import type { PeriodChoice } from '@/lib/period'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'
import { loadMoney } from './money'

type Project = Awaited<ReturnType<typeof listProjects>>[number]
type Source = Awaited<ReturnType<typeof listTrafficSources>>[number]

/** The lists of the page, each card with its tabs. */
export const TRAFFIC_CARDS = {
  sources: ['channel', 'source', 'campaign'],
  pages: ['page', 'entry', 'exit'],
  places: ['country'],
  devices: ['device', 'browser', 'os', 'screen'],
} as const satisfies Record<string, readonly TrafficDimension[]>

/** Rows each list shows before "Details". */
export const LIST_ROWS = 6

export interface TrafficTotals extends TrafficSummary {
  /** Share of returning visitors, when some source in scope counts them. */
  returning: number | null
  /** Share of visits that saw one page; null without visits. */
  bounce: number | null
  /** Average seconds a page was in view; null when no page sent its time. */
  timeOnPage: number | null
}

/** Money's revenue over the visitors of the products that use Money. */
export interface RevenuePerVisitor {
  /** Minor units of `currency` per visitor, not rounded. */
  value: number
  currency: string
}

export interface TrafficList {
  rows: TrafficRow[]
  /** Different values in the period: "184 sources". */
  total: number
}

/** A goal with how many reached it in the period, with the page's filters. */
export interface TrafficGoalRow extends GoalCount {
  id: string
  projectId: string
  name: string
  kind: 'page' | 'event'
  match: string
  /** Visitors who reached it over the visitors of its product; null without visitors. */
  rate: number | null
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
  /**
   * Null when no product in scope uses Money; 'filtered' when the page has a
   * filter other than product (a payment does not say where its buyer came from).
   */
  revenuePerVisitor: RevenuePerVisitor | 'filtered' | null
  lists: Partial<Record<TrafficDimension, TrafficList>>
  goals: TrafficGoalRow[]
  /**
   * History imported from another tool whose days fall in the period: the
   * first and last of them, and whether the numbers include it (no filter
   * but product).
   */
  imported: { firstDay: string; lastDay: string; counted: boolean } | null
  /** For one product: its events, offered when making a goal. */
  events: string[]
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
  const [settings, allProjects, allSources, areas, incidents, moneyLinks, allGoals, imports] =
    await Promise.all([
      getOrganizationSettings(db, orgId),
      listProjects(db, orgId),
      listTrafficSources(db, orgId),
      listOrgAreas(db, orgId),
      listOpenIncidents(db, orgId),
      listConnectionProjects(db, orgId),
      listGoals(db, orgId, projectIds),
      listTrafficImports(db, orgId, projectIds),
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
    goals: allGoals,
    imported: imports.some((i) => keep(i.projectId)),
  }
  const previousScope = { ...scope, ...period.previous }
  // Imports whose days fall in the period, for the note under the chart.
  const firstDay = period.from.toLocaleDateString('en-CA', { timeZone })
  const lastDay = new Date(period.to.getTime() - 1).toLocaleDateString('en-CA', { timeZone })
  const inPeriod = imports.filter(
    (i) => keep(i.projectId) && i.firstDay <= lastDay && i.lastDay >= firstDay,
  )

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const empty: TrafficSummary = { pageviews: 0, visitors: 0, bots: 0 }
  const still = { visits: 0, bounces: 0, timedViews: 0, viewMs: 0 }
  // Revenue per visitor, as the Overview picks the products that use Money.
  const moneyIds = projects
    .map((p) => p.id)
    .filter(
      (id) =>
        areas.get(id)?.get('money') === 'set_up' || moneyLinks.some((l) => l.projectId === id),
    )
  const filtered = filters.some((f) => f.dimension !== 'product')
  const moneyWork =
    moneyIds.length > 0 && !filtered
      ? loadMoney(orgId, moneyIds, { period: choice, metric: 'revenue' }, now).catch(() => {
          complete = false
          return null
        })
      : Promise.resolve(null)
  const several = projects.length > 1
  const dimensions: TrafficDimension[] = [
    ...(several ? (['product'] as const) : []),
    ...(!several && sources.length > 1 ? (['origin'] as const) : []),
    ...Object.values(TRAFFIC_CARDS).flat(),
  ]

  const [
    summary,
    before,
    engaged,
    engagedBefore,
    returning,
    returningBefore,
    series,
    previousSeries,
    online,
    lists,
    money,
    reached,
    events,
    importedByProduct,
  ] = await Promise.all([
    safe(() => trafficSummary(clickhouse, scope), empty),
    safe(() => trafficSummary(clickhouse, previousScope), empty),
    safe(() => trafficEngagement(clickhouse, scope), still),
    safe(() => trafficEngagement(clickhouse, previousScope), still),
    safe(() => trafficReturning(clickhouse, scope, counting), null),
    safe(() => trafficReturning(clickhouse, previousScope, counting), null),
    safe(() => trafficSeries(clickhouse, scope, period.bucket), []),
    safe(() => trafficSeries(clickhouse, previousScope, period.bucket), []),
    safe(() => onlineNow(clickhouse, scope, now), 0),
    Promise.all(
      dimensions.map(async (dimension) => {
        const [rows, total] = await Promise.all([
          safe(
            () =>
              trafficBreakdown(clickhouse, scope, dimension, {
                limit:
                  dimension === 'product'
                    ? projects.length
                    : dimension === 'origin'
                      ? sources.length
                      : LIST_ROWS,
                byProduct: several,
              }),
            [],
          ),
          safe(() => trafficDistinct(clickhouse, scope, dimension, several), 0),
        ])
        return [dimension, { rows, total }] as const
      }),
    ),
    moneyWork,
    safe(() => goalConversions(clickhouse, scope, allGoals), new Map<string, GoalCount>()),
    projects.length === 1
      ? safe(
          () =>
            usageEvents(
              clickhouse,
              { orgId, projectIds: scope.projectIds ?? [], from: period.from, to: period.to },
              [],
              100,
            ).then((rows) => rows.map((r) => r.event)),
          [],
        )
      : Promise.resolve([]),
    // Goals count only Octadash's own visits: their rate leaves imported visitors out.
    allGoals.length > 0 && inPeriod.length > 0
      ? safe(() => importedTotals(clickhouse, scope), new Map<string, ImportedTotals>())
      : Promise.resolve(new Map<string, ImportedTotals>()),
  ])

  const share = (r: { visitors: number; returning: number } | null) =>
    r && r.visitors > 0 ? r.returning / r.visitors : null
  const engagement = (e: typeof still) => ({
    bounce: e.visits > 0 ? e.bounces / e.visits : null,
    timeOnPage: e.timedViews > 0 ? e.viewMs / e.timedViews / 1000 : null,
  })
  const productRows = lists.find(([d]) => d === 'product')?.[1].rows ?? []
  const visitorsOf = (projectId: string) =>
    (several ? (productRows.find((r) => r.value === projectId)?.visitors ?? 0) : summary.visitors) -
    (importedByProduct.get(projectId)?.visitors ?? 0)
  const moneyVisitors = several
    ? productRows.filter((r) => moneyIds.includes(r.value)).reduce((n, r) => n + r.visitors, 0)
    : summary.visitors
  const sending = new Set(
    (lists.find(([d]) => d === 'product')?.[1].rows ?? []).map((r) => r.value),
  )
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
    totals: { ...summary, returning: share(returning), ...engagement(engaged) },
    previous: { ...before, returning: share(returningBefore), ...engagement(engagedBefore) },
    series,
    previousSeries,
    online,
    revenuePerVisitor:
      moneyIds.length === 0
        ? null
        : filtered
          ? 'filtered'
          : money && moneyVisitors > 0
            ? { value: money.totals.revenue / moneyVisitors, currency: money.currency }
            : null,
    lists: Object.fromEntries(lists),
    goals: allGoals
      .filter((g) => keep(g.projectId))
      .map((g) => {
        const count = reached.get(g.id) ?? { visitors: 0, completions: 0 }
        const visitors = visitorsOf(g.projectId)
        return { ...g, ...count, rate: visitors > 0 ? count.visitors / visitors : null }
      }),
    imported:
      inPeriod.length > 0
        ? {
            // The imported days inside the period.
            firstDay: [firstDay, inPeriod.map((i) => i.firstDay).sort()[0] as string]
              .sort()
              .at(-1) as string,
            lastDay: [
              lastDay,
              inPeriod
                .map((i) => i.lastDay)
                .sort()
                .at(-1) as string,
            ].sort()[0] as string,
            counted: importedCounts(scope),
          }
        : null,
    events,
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
