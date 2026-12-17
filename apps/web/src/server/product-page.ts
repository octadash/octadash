import {
  type AreaId,
  compileLogQuery,
  errorSeries,
  getOrganizationSettings,
  hasTrafficImports,
  issueStats,
  type LogBucket,
  listIssues,
  listMonitors,
  listProjectAreas,
  listSources,
  logHistogram,
  opensArea,
  type ProjectAreaState,
  parseLogQuery,
  responseSeries,
  type TrafficRow,
  trafficBreakdown,
  uptimeHistory,
} from '@octadash/db'
import { type PeriodChoice, resolveChoice } from '@/lib/period'
import { services } from './context'
import {
  type HourState,
  limitOverview,
  loadOverview,
  type Overview,
  type OverviewProduct,
} from './overview'
import { safeMonitorStats } from './uptime-view'

/**
 * The product page: the Overview's pattern for one product (numbers, chart,
 * timeline by monitor), then one card per area with that area's short summary.
 */

export interface MonitorLine {
  id: string
  name: string
  status: 'up' | 'down' | 'unknown'
  paused: boolean
  uptime: number | null
  medianMs: number | null
  certDays: number | null
  /** One cell per day of the last 30. */
  days: HourState[]
}

export interface ProductPage {
  overview: Overview
  states: Map<AreaId, ProjectAreaState>
  monitors: MonitorLine[]
  /** Response time per chart bucket, now and before. */
  response: {
    current: { at: Date; medianMs: number | null }[]
    previous: { at: Date; medianMs: number | null }[]
  } | null
  sources: { name: string; platform: string; areas: string[] }[]
  /** The Errors card: the issues hit most in the period and events per day, 14 days. */
  errors: {
    issues: {
      id: string
      type: string
      value: string
      culprit: string
      events: number
      people: number
      isNew: boolean
    }[]
    days: { at: Date; events: number }[]
  } | null
  /** The Logs card: lines per slice of the period by level. */
  logs: LogBucket[] | null
  /** Top values for the Traffic card, by visitors. */
  traffic: Record<'source' | 'page' | 'country' | 'device', TrafficRow[]> | null
}

const DAY = 86_400_000

export async function loadProductPage(
  orgId: string,
  product: OverviewProduct,
  choice: PeriodChoice,
  now = new Date(),
): Promise<ProductPage> {
  const { db, clickhouse } = services()
  const { timeZone } = await getOrganizationSettings(db, orgId)
  const period = resolveChoice(choice, now, timeZone)
  // The Overview's numbers and the cards' own queries run side by side.
  const overviewWork = loadOverview(orgId, [product], choice, now, { timeZone })
  const earliest = period.previous.from
  const scope = {
    orgId,
    projectIds: [product.id],
    from: period.from,
    to: period.to,
    timeZone,
    imported: await hasTrafficImports(db, orgId, [product.id], earliest, period.to).catch(
      () => false,
    ),
  }
  const quiet = <T>(work: Promise<T>, fallback: T) => work.catch(() => fallback)
  const basicsWork = Promise.all([
    listProjectAreas(db, orgId, product.id),
    listMonitors(db, orgId, product.id),
    listSources(db, orgId, product.id),
  ])
  const month = { ...scope, from: new Date(now.getTime() - 30 * DAY), to: now }
  const uptimeWork = basicsWork.then(([, monitors]) =>
    Promise.all([
      safeMonitorStats(
        clickhouse,
        orgId,
        monitors.map((m) => m.id),
      ),
      quiet(uptimeHistory(clickhouse, month, 'day', 'monitor'), new Map()),
      monitors.length > 0 ? quiet(responseSeries(clickhouse, scope, period.chart), []) : [],
      monitors.length > 0
        ? quiet(responseSeries(clickhouse, { ...scope, ...period.previous }, period.chart), [])
        : [],
    ]),
  )
  const trafficWork = overviewWork.then((overview) =>
    overview.traffic === null
      ? null
      : Promise.all([
          quiet(trafficBreakdown(clickhouse, scope, 'source', 5), []),
          quiet(trafficBreakdown(clickhouse, scope, 'page', 5), []),
          quiet(trafficBreakdown(clickhouse, scope, 'country', 5), []),
          quiet(trafficBreakdown(clickhouse, scope, 'device', 5), []),
        ]),
  )

  const fortnight = { ...scope, from: new Date(now.getTime() - 14 * DAY), to: now }
  const errorsWork = overviewWork.then((overview) =>
    overview.errors === null
      ? null
      : Promise.all([
          listIssues(db, orgId, {
            projectIds: [product.id],
            tab: 'unresolved',
            since: period.from,
            userId: '',
            limit: 50,
          }),
          quiet(issueStats(clickhouse, scope, 1), new Map()),
          quiet(errorSeries(clickhouse, fortnight, 'day'), []),
        ]),
  )

  const logsWork = basicsWork.then(([areaStates]) =>
    areaStates.get('logs') === 'set_up'
      ? quiet(
          logHistogram(
            clickhouse,
            { orgId, projectIds: [product.id], from: period.from, to: period.to },
            compileLogQuery(parseLogQuery(''), new Map()),
            Math.max(60, Math.round((period.to.getTime() - period.from.getTime()) / 24_000)),
          ),
          null,
        )
      : null,
  )

  const [
    overview,
    [areaStates, monitors, sources],
    [stats, history, current, previous],
    traffic,
    errorParts,
    logs,
  ] = await Promise.all([overviewWork, basicsWork, uptimeWork, trafficWork, errorsWork, logsWork])
  const usesTraffic = traffic !== null
  const usesErrors = errorParts !== null
  const [unresolved, issueNumbers, errorDays] = errorParts ?? [[], new Map(), []]
  const topIssues = unresolved
    .map((issue) => ({
      id: issue.id,
      type: issue.type,
      value: issue.value,
      culprit: issue.culprit,
      events: issueNumbers.get(issue.id)?.events ?? 0,
      people: issueNumbers.get(issue.id)?.people ?? 0,
      isNew: issue.first_seen >= period.from,
    }))
    .filter((issue) => issue.events > 0)
    .sort((a, b) => b.events - a.events)
    .slice(0, 3)

  // Uptime is set up when it has monitors, whatever was stored before.
  const states = new Map(areaStates)
  if (monitors.length > 0) states.set('uptime', 'set_up')
  else if (states.get('uptime') === 'set_up') states.delete('uptime')
  if (usesTraffic && !states.has('traffic')) states.set('traffic', 'set_up')
  if (usesErrors && !states.has('errors')) states.set('errors', 'set_up')

  return {
    overview,
    states,
    monitors: monitors.map((m) => {
      const s = stats.get(m.id)
      const past = history.get(m.id)
      return {
        id: m.id,
        name: m.name,
        status: m.status,
        paused: m.paused,
        uptime: s?.uptime ?? null,
        medianMs: s?.medianMs ?? null,
        certDays: s?.certDays ?? null,
        days: (past?.buckets ?? Array.from({ length: 30 }, () => ({ checks: 0, downs: 0 }))).map(
          (b: { checks: number; downs: number }) =>
            b.checks === 0 ? 'none' : b.downs > 0 ? 'down' : 'up',
        ),
      }
    }),
    response: monitors.length > 0 ? { current, previous } : null,
    sources: sources.map((s) => ({ name: s.name, platform: s.platform, areas: s.areas })),
    traffic: traffic
      ? { source: traffic[0], page: traffic[1], country: traffic[2], device: traffic[3] }
      : null,
    logs,
    errors: usesErrors
      ? { issues: topIssues, days: errorDays.map((d) => ({ at: d.at, events: d.events })) }
      : null,
  }
}

/** The product page as a person limited to some areas reads it: only those areas' cards and numbers. */
export function limitProductPage(page: ProductPage, areas: readonly string[] | null): ProductPage {
  if (areas === null) return page
  const opens = (area: string) => opensArea(areas, area)
  return {
    ...page,
    overview: limitOverview(page.overview, areas),
    monitors: opens('uptime') ? page.monitors : [],
    response: opens('uptime') ? page.response : null,
    errors: opens('errors') ? page.errors : null,
    logs: opens('logs') ? page.logs : null,
    traffic: opens('traffic') ? page.traffic : null,
  }
}
