import {
  compileLogQuery,
  DEFAULT_LOG_RETENTION_DAYS,
  errorsInTraces,
  getGroupBySlug,
  getOrganizationSettings,
  healthCheckCount,
  type LogBucket,
  type LogLine,
  type LogPattern,
  type LogProblem,
  type LogSearch,
  listLogSearches,
  listOrgSources,
  listProjects,
  logHistogram,
  logPatterns,
  logProblems,
  logRetention,
  parseLogQuery,
  productsIn,
  requestIdOf,
  searchLogs,
} from '@octadash/db'
import { histogramStep, LOG_PAGE, type LogsState } from '@/lib/logs'
import { type ScopeSource, scopeSources } from '@/lib/source-scope'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

type Project = Awaited<ReturnType<typeof listProjects>>[number]

/** A line as the browser gets it: with its product and the error in its trace. */
export interface ShownLine extends LogLine {
  product: { name: string; slug: string }
  /** Name of the source that sent it. */
  source: string
  /** Errors in the same trace, with the issue to open. */
  error: { count: number; href: string } | null
  /** The request or correlation id an attribute carries, or ''. */
  requestId: string
}

/** A pattern as Logs › Patterns shows it: with its products and the sources it can be left out of. */
export interface ShownPattern extends LogPattern {
  products: { name: string; slug: string }[]
  sources: { id: string; name: string }[]
}

export interface LogsData {
  period: TrafficPeriod
  timeZone: string
  projects: Project[]
  lines: ShownLine[]
  histogram: LogBucket[]
  /** Lines by level for the search without its level terms: the summary's filters. */
  levels: { error: number; warn: number; info: number }
  /** The errors and warnings that repeat the most, grouped by message. */
  problems: (LogProblem & { product: { name: string; slug: string } })[]
  /** Every line of the search grouped by pattern, when the person asked for them; null otherwise. */
  patterns: ShownPattern[] | null
  /** Seconds per bar. */
  step: number
  total: number
  searches: LogSearch[]
  /** Days kept: one number when every product in scope keeps the same. */
  retention: { min: number; max: number }
  /** Sources of the products in scope, for the source filter. */
  sources: ScopeSource[]
  /** The source the page is filtered to, when it belongs to the scope. */
  source: ScopeSource | null
  /** Products in scope with a source that sends logs. */
  sending: number
  /** `product:` names in the search that match no product. */
  unknownProducts: string[]
  /** Health checks the list leaves out; 0 when the person shows them. */
  hiddenHealthChecks: number
  /** Any line in the last 90 days, so an empty search is told apart from nothing set up. */
  anyLine: boolean
  complete: boolean
}

/** The products of a scope: everything (null), a group or one product, checked against the organization. */
export async function scopeProjects(orgId: string, scope: string): Promise<Project[] | null> {
  const { db } = services()
  const projects = await listProjects(db, orgId)
  if (scope === 'all') return projects
  const [kind, slug] = [scope.slice(0, 2), scope.slice(2)]
  if (kind === 'p:') {
    const project = projects.find((p) => p.slug === slug)
    return project ? [project] : null
  }
  if (kind === 'g:') {
    const group = await getGroupBySlug(db, orgId, slug)
    return group ? projects.filter((p) => group.project_ids.includes(p.id)) : null
  }
  return null
}

/**
 * Lines for the list: newest first, or older than `before` ("Load older"), or
 * newer than `after` (Live). Each with its product and the error of its trace.
 */
export async function loadLines(
  orgId: string,
  projects: Project[],
  allProjects: Project[],
  q: string,
  period: { from: Date; to: Date },
  cursor: { before?: string; after?: string } = {},
  sources: { id: string; name: string }[] = [],
  sourceIds: string[] = [],
  hideHealthChecks = false,
): Promise<ShownLine[]> {
  const { clickhouse } = services()
  const query = compileLogQuery(parseLogQuery(q), new Map(allProjects.map((p) => [p.slug, p.id])))
  const lines = await searchLogs(
    clickhouse,
    {
      orgId,
      projectIds: projects.map((p) => p.id),
      sourceIds,
      from: period.from,
      to: period.to,
      hideHealthChecks,
    },
    query,
    { limit: LOG_PAGE, ...cursor },
  )
  const errors = await errorsInTraces(
    clickhouse,
    orgId,
    lines.map((l) => l.traceId),
  ).catch(() => new Map())
  const byId = new Map(allProjects.map((p) => [p.id, p]))
  const sourceName = new Map(sources.map((s) => [s.id, s.name]))
  return lines.map((line) => {
    const product = byId.get(line.projectId)
    const error = line.traceId ? errors.get(line.traceId) : undefined
    const errorProduct = error ? byId.get(error.projectId) : undefined
    return {
      ...line,
      product: { name: product?.name ?? '', slug: product?.slug ?? '' },
      source: sourceName.get(line.sourceId) ?? '',
      requestId: requestIdOf(line.attributes, line.resource),
      error:
        error && errorProduct
          ? { count: error.count, href: `/p/${errorProduct.slug}/errors/${error.issueId}` }
          : null,
    }
  })
}

/** Everything the Logs page shows, for every product (null), a group or one product. */
export async function loadLogs(
  orgId: string,
  projectIds: string[] | null,
  state: LogsState,
  now = new Date(),
): Promise<LogsData> {
  const { db, clickhouse } = services()
  const [settings, allProjects, sources, searches] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOrgSources(db, orgId),
    listLogSearches(db, orgId),
  ])
  const timeZone = settings.timeZone
  const period = trafficPeriod(state.period, now, timeZone)
  const projects = allProjects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const ids = projects.map((p) => p.id)
  const terms = parseLogQuery(state.q)
  const slugs = new Map(allProjects.map((p) => [p.slug, p.id]))
  const query = compileLogQuery(terms, slugs)
  const step = histogramStep(period.to.getTime() - period.from.getTime())
  const { sources: inScope, source } = scopeSources(sources, projects, state.source)
  const sourceIds = source ? [source.id] : []
  const scope = {
    orgId,
    projectIds: ids,
    sourceIds,
    from: period.from,
    to: period.to,
    hideHealthChecks: !state.health,
  }

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const anyLevel = compileLogQuery(
    terms.filter((term) => !(term.kind === 'field' && /^(level|severity)$/i.test(term.field))),
    slugs,
  )
  const whole = Math.max(1, Math.ceil((period.to.getTime() - period.from.getTime()) / 1000))
  const [lines, histogram, seen, retention, hiddenHealthChecks, problems, byLevel, patterns] =
    await Promise.all([
      safe(
        () =>
          loadLines(
            orgId,
            projects,
            allProjects,
            state.q,
            period,
            {},
            sources,
            sourceIds,
            !state.health,
          ),
        [] as ShownLine[],
      ),
      safe(() => logHistogram(clickhouse, scope, query, step), [] as LogBucket[]),
      safe(
        () =>
          searchLogs(
            clickhouse,
            {
              ...scope,
              sourceIds: [],
              from: new Date(now.getTime() - 90 * 86_400_000),
              to: now,
              hideHealthChecks: false,
            },
            compileLogQuery([]),
            { limit: 1 },
          ),
        [],
      ),
      logRetention(db, ids),
      state.health
        ? 0
        : safe(() => healthCheckCount(clickhouse, { ...scope, hideHealthChecks: false }, query), 0),
      safe(() => logProblems(clickhouse, scope, query), [] as LogProblem[]),
      safe(() => logHistogram(clickhouse, scope, anyLevel, whole), [] as LogBucket[]),
      state.patterns
        ? safe(() => logPatterns(clickhouse, scope, query, 30), [] as LogPattern[])
        : null,
    ])
  const days = [...retention.values()]
  const sendingIds = new Set(
    sources.filter((s) => s.areas.includes('logs')).map((s) => s.project_id),
  )
  return {
    period,
    timeZone,
    projects,
    lines,
    histogram,
    levels: byLevel.reduce(
      (n, b) => ({ error: n.error + b.error, warn: n.warn + b.warn, info: n.info + b.info }),
      { error: 0, warn: 0, info: 0 },
    ),
    patterns:
      patterns?.map((p) => ({
        ...p,
        products: p.projectIds.flatMap((id) => {
          const found = allProjects.find((x) => x.id === id)
          return found ? [{ name: found.name, slug: found.slug }] : []
        }),
        sources: p.sourceIds.flatMap((id) => {
          const found = sources.find((s) => s.id === id)
          return found ? [{ id: found.id, name: found.name }] : []
        }),
      })) ?? null,
    problems: problems.map((p) => {
      const found = allProjects.find((x) => x.id === p.projectId)
      return { ...p, product: { name: found?.name ?? '', slug: found?.slug ?? '' } }
    }),
    step,
    total: histogram.reduce((n, b) => n + b.error + b.warn + b.info, 0),
    searches,
    retention: {
      min: days.length > 0 ? Math.min(...days) : DEFAULT_LOG_RETENTION_DAYS,
      max: days.length > 0 ? Math.max(...days) : DEFAULT_LOG_RETENTION_DAYS,
    },
    sending: projects.filter((p) => sendingIds.has(p.id)).length,
    unknownProducts: productsIn(terms).filter((slug) => !slugs.has(slug)),
    hiddenHealthChecks,
    anyLine: seen.length > 0 || lines.length > 0 || hiddenHealthChecks > 0,
    complete,
    sources: inScope,
    source,
  }
}
