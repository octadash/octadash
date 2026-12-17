import {
  bucketTimes,
  compileLogQuery,
  countNewIssues,
  countSecurityMonitors,
  DEFAULT_BASIS,
  type DeployRow,
  deployAt,
  type ErrorPoint,
  errorSeries,
  errorsByProduct,
  fillSeries,
  getOrganizationSettings,
  hasTrafficImports,
  isProductionEnvironment,
  type LogBucket,
  listConnectionProjects,
  listCostShares,
  listDeploys,
  listFindings,
  listIncidentsBetween,
  listOrgAreas,
  listOrgMonitors,
  listOrgSources,
  listSignupEvents,
  logHistogram,
  onlineNow,
  opensArea,
  type ProductUptimeHistory,
  responseSeries,
  signupsByProduct,
  type TrafficPoint,
  trafficBreakdown,
  trafficSeries,
  trafficSeriesByProduct,
  uptimeHistory,
  uptimeTotals,
  usageSeries,
  usageTotals,
} from '@octadash/db'
import { type ProductStatus, worstStatus } from '@/lib/monitors'
import { type PeriodChoice, type Range, resolveChoice } from '@/lib/period'
import { services } from './context'
import { loadCosts } from './costs'
import { loadMoney } from './money'
import { loadResult } from './result'

/**
 * Everything the Overview shows for a scope (every product, a group or one
 * product) over a period. Each area adds its numbers only where a product uses
 * it; ClickHouse being down leaves the numbers empty, never the page broken.
 */

export interface OverviewProduct {
  id: string
  slug: string
  name: string
}

export type HourState = 'up' | 'down' | 'none'

export interface OverviewRow extends OverviewProduct {
  status: ProductStatus
  /** An emergency open right now: the row goes first and says so. `takenBy`: who is on it. */
  emergency: { since: Date; takenBy: string | null } | null
  uptime: { ratio: number | null; hours: HourState[] } | null
  traffic: { visitors: number; previous: number; spark: number[] } | null
  /** Errors in the period, when the product uses Errors. */
  errors: { events: number; previous: number; issues: number } | null
  /** Sign-ups in the period, when the product uses Product usage. */
  signups: { count: number; previous: number } | null
  /** Paid in the period and MRR now, in the organization's currency, when a gateway serves it. */
  money: { revenue: number; mrr: number | null } | null
  /** Costs and margin in the period (by days), when a cost is connected. */
  costs: { cost: number; margin: number | null } | null
}

export interface TimelineItem {
  /** A deploy is a moment (from = to), when it went live. */
  kind: 'down' | 'notice' | 'deploy'
  from: Date
  /** Null while still open. */
  to: Date | null
  /** Incident kind, for the sentence: monitor_down, heartbeat_missed, cert_expiring; or deploy. */
  incident: string
  name: string | null
  /** A deploy's page, where it was made. */
  link?: string | null
}

export interface Overview {
  period: Range
  timeZone: string
  /** False when ClickHouse did not answer: numbers from it are missing. */
  complete: boolean
  uptime: {
    products: number
    upNow: number
    ratio: number | null
    spark: number[]
    /** Median response time of the checks that answered, in the period and the one before. */
    responseMs: number | null
    previousResponseMs: number | null
    responseSpark: number[]
  } | null
  /** Emergencies (not signals) that started in the period and the one before, and open now. */
  emergencies: { started: number; previous: number; open: number }
  /**
   * Security findings to act on now (open or reopened; accepted ones left
   * out), when some product has a site or API watched or a finding.
   */
  security: { open: number; serious: number } | null
  traffic: {
    visitors: number
    previous: number
    pageviews: number
    previousPageviews: number
    online: number
    series: TrafficPoint[]
    previousSeries: TrafficPoint[]
  } | null
  errors: {
    events: number
    previous: number
    /** Issues first seen in the period. */
    newIssues: number
    series: ErrorPoint[]
    previousSeries: ErrorPoint[]
  } | null
  signups: {
    count: number
    previous: number
    series: { at: Date; count: number }[]
    previousSeries: { at: Date; count: number }[]
    /** People who did anything in the period (distinct), and in the one before. */
    active: number
    previousActive: number
    activeSpark: number[]
  } | null
  /** Log lines at error or fatal and at warn, when some product sends logs. */
  logs: { errors: number; previous: number; warnings: number; spark: number[] } | null
  /** Minor units of `currency`. */
  money: {
    currency: string
    revenue: number
    previous: number
    /** Null when nothing in scope is sold as a subscription. */
    mrr: number | null
    series: { at: Date; revenue: number }[]
    previousSeries: { at: Date; revenue: number }[]
    /** How MRR moved in the period; null with one-off sales only. */
    movements: { added: number; lost: number; churned: number } | null
    mrrSpark: number[]
    /** Subscriptions ended over those active at the start, in percent. */
    churn: number | null
  } | null
  /** Minor units of `currency`; by whole days, so 24 hours reads as today. */
  costs: {
    currency: string
    spend: number
    previous: number
    margin: number | null
    /** This calendar month so far and its forecast, whatever the period. */
    month: number
    forecast: number
    /** Paid less refunded in the same days, so spend and profit compare. */
    revenue: number
    /** The AI part of `spend`, in the period and the one before. */
    ai: { spend: number; previous: number }
  } | null
  /** This calendar month so far, as the Result page counts it, when money or costs are in use. */
  result: { month: string; result: number; margin: number | null; currency: string } | null
  /** Emergency starts and production deploys, to mark on the chart. */
  marks: { at: Date; product: string; kind: 'emergency' | 'deploy'; label: string }[]
  rows: OverviewRow[]
  timeline: { product: OverviewProduct; items: TimelineItem[] }[]
}

async function safely<T>(work: () => Promise<T>, fallback: T, failed: () => void): Promise<T> {
  try {
    return await work()
  } catch {
    failed()
    return fallback
  }
}

export async function loadOverview(
  orgId: string,
  products: OverviewProduct[],
  choice: PeriodChoice,
  now = new Date(),
  /**
   * `lean`: only what TV mode reads, without the extra tiles' queries.
   * `everyProduct`: the scope is the whole organization, so the month's result
   * counts the expenses of no product too, as the Result page does.
   * `timeZone`: the organization's, when the caller already read it.
   */
  options: { lean?: boolean; everyProduct?: boolean; timeZone?: string } = {},
): Promise<Overview> {
  const lean = options.lean === true
  const { db, clickhouse } = services()
  const timeZone = options.timeZone ?? (await getOrganizationSettings(db, orgId)).timeZone
  const period = resolveChoice(choice, now, timeZone)
  const ids = products.map((p) => p.id)
  const earliest = period.previous.from
  const scope = {
    orgId,
    projectIds: ids,
    from: period.from,
    to: period.to,
    timeZone,
    imported: await hasTrafficImports(db, orgId, ids, earliest, period.to).catch(() => false),
  }
  const previousScope = { ...scope, ...period.previous }

  let complete = true
  const failed = () => {
    complete = false
  }
  // Every query starts as soon as what it needs is known, not after the one
  // before it: the page waits for the longest chain, not for their sum.
  const basicsWork = Promise.all([
    listOrgMonitors(db, orgId),
    listOrgAreas(db, orgId),
    listIncidentsBetween(db, orgId, ids, period.from, period.to),
    listConnectionProjects(db, orgId),
    listCostShares(db, orgId),
    lean ? [] : listOrgSources(db, orgId),
    lean ? [] : listIncidentsBetween(db, orgId, ids, period.previous.from, period.previous.to),
    lean ? [] : listFindings(db, orgId, ids, ['open', 'reopened']),
    lean ? 0 : countSecurityMonitors(db, orgId, ids),
    lean
      ? []
      : listDeploys(db, {
          orgId,
          projectIds: ids,
          from: period.from,
          to: period.to,
          statuses: ['finished'],
          limit: 300,
        })
          .then((rows) => rows.filter((d) => isProductionEnvironment(d.environment)))
          .catch(() => [] as DeployRow[]),
  ])

  const anyLine = compileLogQuery([])
  const step = period.chart === 'hour' ? 3600 : 86_400
  const noLogs: LogBucket[] = []
  const noTotals = { checks: 0, ups: 0, medianMs: null }
  const uptimeAndLogsWork = basicsWork.then(([monitors, areas, , , , sources]) => {
    const watchedIds = new Set(monitors.filter((m) => !m.paused).map((m) => m.project_id))
    const monitorIds = ids.filter((id) => watchedIds.has(id))
    const logIds = ids.filter(
      (id) =>
        areas.get(id)?.get('logs') === 'set_up' ||
        sources.some((s) => s.project_id === id && s.areas.includes('logs')),
    )
    const logScope = { orgId, projectIds: logIds, from: period.from, to: period.to }
    const monitorScope = { ...scope, projectIds: monitorIds }
    return Promise.all([
      logIds,
      lean || monitorIds.length === 0
        ? noTotals
        : safely(() => uptimeTotals(clickhouse, monitorScope), noTotals, failed),
      lean || monitorIds.length === 0
        ? noTotals
        : safely(
            () => uptimeTotals(clickhouse, { ...monitorScope, ...period.previous }),
            noTotals,
            failed,
          ),
      lean || monitorIds.length === 0
        ? []
        : safely(() => responseSeries(clickhouse, monitorScope, period.chart), [], failed),
      lean || logIds.length === 0
        ? noLogs
        : safely(
            () => logHistogram(clickhouse, { ...logScope, hideHealthChecks: true }, anyLine, step),
            noLogs,
            failed,
          ),
      lean || logIds.length === 0
        ? noLogs
        : safely(
            () =>
              logHistogram(
                clickhouse,
                { ...logScope, ...period.previous, hideHealthChecks: true },
                anyLine,
                step,
              ),
            noLogs,
            failed,
          ),
    ] as const)
  })

  const trafficWork = Promise.all([
    safely(
      () => uptimeHistory(clickhouse, scope, period.row),
      new Map<string, ProductUptimeHistory>(),
      failed,
    ),
    Promise.resolve(bucketTimes(scope, period.row)),
    safely(() => trafficBreakdown(clickhouse, scope, 'product', ids.length), [], failed),
    safely(() => trafficBreakdown(clickhouse, previousScope, 'product', ids.length), [], failed),
    safely(() => trafficSeries(clickhouse, scope, period.chart), [], failed),
    safely(() => trafficSeries(clickhouse, previousScope, period.chart), [], failed),
    safely(
      () => trafficSeriesByProduct(clickhouse, scope, period.row),
      new Map<string, TrafficPoint[]>(),
      failed,
    ),
    safely(() => onlineNow(clickhouse, scope, now), 0, failed),
  ])

  const noErrors = new Map<string, { events: number; issues: number }>()
  const errorsWork = Promise.all([
    safely(() => errorsByProduct(clickhouse, scope), noErrors, failed),
    safely(() => errorsByProduct(clickhouse, previousScope), noErrors, failed),
    safely(() => errorSeries(clickhouse, scope, period.chart), [] as ErrorPoint[], failed),
    safely(() => errorSeries(clickhouse, previousScope, period.chart), [] as ErrorPoint[], failed),
    countNewIssues(db, orgId, ids, period.from, period.to),
  ])

  // Product usage, Money and Costs, only for the products that use them: set
  // up, or with sign-ups, a gateway or a cost.
  const signupsWork = listSignupEvents(db, orgId, ids).then(async (signupRule) => {
    const [signupsNow, signupsBefore] = await Promise.all([
      safely(() => signupsByProduct(clickhouse, scope, signupRule), new Map(), failed),
      safely(() => signupsByProduct(clickhouse, previousScope, signupRule), new Map(), failed),
    ])
    return { signupRule, signupsNow, signupsBefore }
  })
  const none = { active: 0, signups: 0, keyEvents: 0 }
  const usageWork = Promise.all([basicsWork, signupsWork]).then(
    ([[, areas], { signupRule, signupsNow, signupsBefore }]) => {
      const usageIds = ids.filter(
        (id) =>
          areas.get(id)?.get('usage') === 'set_up' || signupsNow.has(id) || signupsBefore.has(id),
      )
      const usageScope = { ...scope, projectIds: usageIds }
      const usagePrevious = { ...previousScope, projectIds: usageIds }
      return Promise.all([
        usageIds,
        usageIds.length > 0
          ? safely(() => usageTotals(clickhouse, usageScope, signupRule, []), none, failed)
          : none,
        usageIds.length > 0
          ? safely(() => usageTotals(clickhouse, usagePrevious, signupRule, []), none, failed)
          : none,
        usageIds.length > 0
          ? safely(
              () => usageSeries(clickhouse, usageScope, period.chart, signupRule, []),
              [],
              failed,
            )
          : [],
        usageIds.length > 0
          ? safely(
              () => usageSeries(clickhouse, usagePrevious, period.chart, signupRule, []),
              [],
              failed,
            )
          : [],
      ] as const)
    },
  )
  const moneyWork = basicsWork.then(([, areas, , moneyLinks, costShares]) => {
    const setUp = (id: string, area: 'money' | 'costs') => areas.get(id)?.get(area) === 'set_up'
    const moneyIds = ids.filter(
      (id) => setUp(id, 'money') || moneyLinks.some((l) => l.projectId === id),
    )
    const costIds = ids.filter(
      (id) => setUp(id, 'costs') || costShares.some((s) => s.projectId === id),
    )
    return Promise.all([
      moneyIds.length > 0
        ? safely(
            () => loadMoney(orgId, moneyIds, { period: choice, metric: 'revenue' }, now),
            null,
            failed,
          )
        : null,
      costIds.length > 0
        ? safely(
            () => loadCosts(orgId, costIds, { period: choice }, now, { summary: true }),
            null,
            failed,
          )
        : null,
      // This month's result, the Result page's number: revenue less fees, tax
      // and costs. Asked with the rest; shown only when Money or Costs answered.
      !lean && (moneyIds.length > 0 || costIds.length > 0)
        ? safely(
            () =>
              loadResult(orgId, options.everyProduct ? null : ids, '9999-12', DEFAULT_BASIS, now),
            null,
            failed,
          )
        : null,
    ] as const)
  })
  const namesWork = basicsWork.then(async ([, , incidents]) => {
    const takers = [...new Set(incidents.map((i) => i.acknowledged_by).filter((id) => id !== null))]
    if (takers.length === 0) return new Map<string, string>()
    const users = await db
      .selectFrom('auth_user')
      .select(['id', 'name'])
      .where('id', 'in', takers)
      .execute()
    return new Map(users.map((u) => [u.id, u.name]))
  })

  const [
    [monitors, areas, incidents, , , , previousIncidents, findings, watched, deploys],
    [logIds, response, previousResponse, responsePoints, logsNow, logsBefore],
    [history, rowBuckets, byProduct, previousByProduct, series, previousSeries, sparks, online],
    [errorsNow, errorsBefore, errorPoints, previousErrorPoints, newIssues],
    { signupsNow, signupsBefore },
    [usageIds, signupTotals, signupPrevious, signupSeries, signupPreviousSeries],
    [money, costs, monthResult],
    names,
  ] = await Promise.all([
    basicsWork,
    uptimeAndLogsWork,
    trafficWork,
    errorsWork,
    signupsWork,
    usageWork,
    moneyWork,
    namesWork,
  ])
  if (money && !money.complete) failed()
  if (costs && !costs.complete) failed()
  const result = money || costs ? monthResult : null
  if (result && !result.complete) failed()

  const visitorsOf = new Map(byProduct.map((r) => [r.value, r.visitors]))
  const previousOf = new Map(previousByProduct.map((r) => [r.value, r.visitors]))
  const open = incidents.filter((i) => i.resolved_at === null && i.level === 'emergency')

  const moneyRow = (id: string) => {
    const row = money?.byProduct.find((p) => p.project.id === id)
    return row ? { revenue: row.revenue, mrr: row.model === 'oneOff' ? null : row.mrr } : null
  }
  const costRow = (id: string) => {
    const row = costs?.byProduct.find((p) => p.project.id === id && p.connected)
    return row ? { cost: row.cost, margin: row.margin } : null
  }

  const rows: OverviewRow[] = products.map((product) => {
    const own = monitors.filter((m) => m.project_id === product.id && !m.paused)
    const past = history.get(product.id)
    const usesTraffic =
      areas.get(product.id)?.get('traffic') === 'set_up' ||
      visitorsOf.has(product.id) ||
      previousOf.has(product.id)
    const usesErrors =
      areas.get(product.id)?.get('errors') === 'set_up' ||
      errorsNow.has(product.id) ||
      errorsBefore.has(product.id)
    const emergency = open
      .filter((i) => i.project_id === product.id)
      .sort((a, b) => a.started_at.getTime() - b.started_at.getTime())[0]
    return {
      ...product,
      status: worstStatus(own.map((m) => m.status)),
      emergency: emergency
        ? {
            since: emergency.started_at,
            takenBy: emergency.acknowledged_by
              ? (names.get(emergency.acknowledged_by) ?? null)
              : null,
          }
        : null,
      uptime:
        own.length > 0 || past
          ? {
              ratio: past && past.checks > 0 ? past.ups / past.checks : null,
              hours: (past?.buckets ?? rowBuckets.map((at) => ({ at, checks: 0, downs: 0 }))).map(
                (b) => (b.checks === 0 ? 'none' : b.downs > 0 ? 'down' : 'up'),
              ),
            }
          : null,
      traffic: usesTraffic
        ? {
            visitors: visitorsOf.get(product.id) ?? 0,
            previous: previousOf.get(product.id) ?? 0,
            spark: fillSeries(sparks.get(product.id) ?? [], rowBuckets).map((p) => p.visitors),
          }
        : null,
      errors: usesErrors
        ? {
            events: errorsNow.get(product.id)?.events ?? 0,
            previous: errorsBefore.get(product.id)?.events ?? 0,
            issues: errorsNow.get(product.id)?.issues ?? 0,
          }
        : null,
      signups: usageIds.includes(product.id)
        ? {
            count: signupsNow.get(product.id) ?? 0,
            previous: signupsBefore.get(product.id) ?? 0,
          }
        : null,
      money: moneyRow(product.id),
      costs: costRow(product.id),
    }
  })
  // Emergencies first, then products that are down, then by visitors, then by name.
  rows.sort(
    (a, b) =>
      Number(Boolean(b.emergency)) - Number(Boolean(a.emergency)) ||
      Number(b.status === 'down') - Number(a.status === 'down') ||
      (b.traffic?.visitors ?? -1) - (a.traffic?.visitors ?? -1) ||
      a.name.localeCompare(b.name),
  )

  const withUptime = rows.filter((r) => r.uptime)
  let checks = 0
  let ups = 0
  for (const id of ids) {
    const past = history.get(id)
    if (!past) continue
    checks += past.checks
    ups += past.ups
  }
  const spark = rowBuckets.map((_, i) => {
    let c = 0
    let d = 0
    for (const past of history.values()) {
      c += past.buckets[i]?.checks ?? 0
      d += past.buckets[i]?.downs ?? 0
    }
    return c === 0 ? 100 : ((c - d) / c) * 100
  })
  const trafficRows = rows.filter((r) => r.traffic)
  const errorRows = rows.filter((r) => r.errors)
  const sum = (m: Map<string, { events: number }>) =>
    [...m.values()].reduce((total, v) => total + v.events, 0)

  const timeline = products
    .map((product) => ({
      product,
      items: [
        ...incidents
          .filter((i) => i.project_id === product.id && i.parent_id === null)
          .map<TimelineItem>((i) => ({
            kind:
              i.kind === 'cert_expiring' ||
              i.kind === 'domain_expiring' ||
              i.kind === 'monitor_slow'
                ? 'notice'
                : 'down',
            from: new Date(Math.max(i.started_at.getTime(), period.from.getTime())),
            to: i.resolved_at,
            incident: i.kind,
            name: nameOf(i.data),
          })),
        ...deploys
          .filter((d) => d.projectId === product.id)
          .map<TimelineItem>((d) => ({
            kind: 'deploy',
            from: deployAt(d),
            to: deployAt(d),
            incident: 'deploy',
            name: [d.name, d.version || d.commit.slice(0, 7)].filter(Boolean).join(' '),
            link: d.url,
          })),
      ].sort((a, b) => a.from.getTime() - b.from.getTime()),
    }))
    .filter((entry) => entry.items.length > 0)

  return {
    period,
    timeZone,
    complete,
    uptime:
      withUptime.length > 0
        ? {
            products: withUptime.length,
            upNow: withUptime.filter((r) => r.status === 'up').length,
            ratio: checks > 0 ? ups / checks : null,
            spark,
            responseMs: response.medianMs,
            previousResponseMs: previousResponse.medianMs,
            responseSpark: responsePoints
              .map((p) => p.medianMs)
              .filter((ms): ms is number => ms !== null),
          }
        : null,
    emergencies: {
      started: startedIn(incidents, period.from),
      previous: startedIn(previousIncidents, period.previous.from),
      open: open.filter((i) => i.parent_id === null).length,
    },
    security:
      watched > 0 || findings.length > 0
        ? {
            open: findings.length,
            serious: findings.filter((f) => f.severity === 'critical' || f.severity === 'high')
              .length,
          }
        : null,
    traffic:
      trafficRows.length > 0
        ? {
            visitors: byProduct.reduce((sum, r) => sum + r.visitors, 0),
            previous: previousByProduct.reduce((sum, r) => sum + r.visitors, 0),
            pageviews: series.reduce((sum, p) => sum + p.pageviews, 0),
            previousPageviews: previousSeries.reduce((sum, p) => sum + p.pageviews, 0),
            online,
            series,
            previousSeries,
          }
        : null,
    errors:
      errorRows.length > 0
        ? {
            events: sum(errorsNow),
            previous: sum(errorsBefore),
            newIssues,
            series: errorPoints,
            previousSeries: previousErrorPoints,
          }
        : null,
    signups:
      usageIds.length > 0
        ? {
            count: signupTotals.signups,
            previous: signupPrevious.signups,
            series: signupSeries.map((p) => ({ at: p.at, count: p.signups })),
            previousSeries: signupPreviousSeries.map((p) => ({ at: p.at, count: p.signups })),
            active: signupTotals.active,
            previousActive: signupPrevious.active,
            activeSpark: signupSeries.map((p) => p.active),
          }
        : null,
    logs:
      logIds.length > 0 && !lean
        ? {
            errors: logsNow.reduce((n, b) => n + b.error, 0),
            previous: logsBefore.reduce((n, b) => n + b.error, 0),
            warnings: logsNow.reduce((n, b) => n + b.warn, 0),
            spark: logsNow.map((b) => b.error),
          }
        : null,
    money: money
      ? {
          currency: money.currency,
          revenue: money.totals.revenue,
          previous: money.previous.revenue,
          mrr: money.model === 'oneOff' ? null : money.totals.mrr,
          series: money.series.map((p) => ({ at: p.at, revenue: p.revenue })),
          previousSeries: money.previousSeries.map((p) => ({ at: p.at, revenue: p.revenue })),
          movements: money.movements
            ? {
                added:
                  money.movements.newMrr + money.movements.reactivation + money.movements.expansion,
                lost: money.movements.churn + money.movements.contraction,
                churned: money.movements.churn,
              }
            : null,
          mrrSpark: money.series.map((p) => p.mrr),
          churn: money.totals.churn,
        }
      : null,
    costs: costs
      ? {
          currency: costs.currency,
          spend: costs.totals.spend,
          previous: costs.previous.spend,
          margin: costs.totals.margin,
          month: costs.month.spent,
          forecast: costs.month.forecast,
          revenue: costs.totals.revenue,
          ai: { spend: costs.ai.period, previous: costs.ai.previous },
        }
      : null,
    result: result
      ? {
          month: result.month,
          result: result.totals.month.result,
          margin: result.totals.month.margin,
          currency: result.currency,
        }
      : null,
    marks: [
      ...incidents
        .filter(
          (i) => i.parent_id === null && i.level === 'emergency' && i.started_at >= period.from,
        )
        .map((i) => ({
          at: i.started_at,
          product: i.project_id,
          kind: 'emergency' as const,
          label: '',
        })),
      ...deploys.map((d) => ({
        at: deployAt(d),
        product: d.projectId,
        kind: 'deploy' as const,
        label: d.version || d.commit.slice(0, 7) || d.name,
      })),
    ],
    rows,
    timeline,
  }
}

/** Emergencies (not signals, not the repeats under one) that started at or after `from`. */
function startedIn(
  incidents: { parent_id: string | null; level: string; started_at: Date }[],
  from: Date,
): number {
  return incidents.filter(
    (i) => i.parent_id === null && i.level === 'emergency' && i.started_at >= from,
  ).length
}

/** What an incident is about: a monitor's name, a key event's, a service's. */
function nameOf(data: unknown): string | null {
  const d = (data ?? {}) as {
    name?: unknown
    event?: unknown
    search?: unknown
    alert?: unknown
    service?: unknown
  }
  if (typeof d.name === 'string') return d.name
  if (typeof d.service === 'string') return d.service
  if (typeof d.search === 'string') return d.search
  if (typeof d.alert === 'string') return d.alert
  return typeof d.event === 'string' ? d.event : null
}

/**
 * The Overview as a person limited to some areas reads it: every section and
 * every column of an area they don't open is gone, as if no product used it.
 * Emergencies stay: they are on the strip for everyone who sees the product.
 */
export function limitOverview(overview: Overview, areas: readonly string[] | null): Overview {
  if (areas === null) return overview
  const opens = (area: string) => opensArea(areas, area)
  return {
    ...overview,
    uptime: opens('uptime') ? overview.uptime : null,
    security: opens('security') ? overview.security : null,
    traffic: opens('traffic') ? overview.traffic : null,
    errors: opens('errors') ? overview.errors : null,
    signups: opens('usage') ? overview.signups : null,
    logs: opens('logs') ? overview.logs : null,
    money: opens('money') ? overview.money : null,
    costs: opens('costs') ? overview.costs : null,
    result: opens('result') ? overview.result : null,
    timeline: opens('uptime')
      ? overview.timeline
      : overview.timeline
          .map((entry) => ({ ...entry, items: entry.items.filter((i) => i.kind !== 'down') }))
          .filter((entry) => entry.items.length > 0),
    rows: overview.rows.map((row) => ({
      ...row,
      uptime: opens('uptime') ? row.uptime : null,
      traffic: opens('traffic') ? row.traffic : null,
      errors: opens('errors') ? row.errors : null,
      signups: opens('usage') ? row.signups : null,
      money: opens('money') ? row.money : null,
      costs: opens('costs') ? row.costs : null,
    })),
  }
}
