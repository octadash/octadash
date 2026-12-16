import {
  countIssues,
  countNewIssues,
  customerNames,
  type ErrorEvent,
  type ErrorPoint,
  type ErrorTotals,
  errorSeries,
  errorTotals,
  getIssue,
  getOrganizationSettings,
  groupNames,
  type IssueFacet,
  type IssueRecord,
  type IssueTab,
  issueAccounts,
  issueEvent,
  issueFacets,
  issueStats,
  lastIssues,
  listIssues,
  listOpenIncidents,
  listOrgAreas,
  listOrgSources,
  listProjects,
  releaseIssueCounts,
  releaseIssueIds,
  releaseStats,
  type Share,
} from '@octadash/db'
import { SETUP_ORDER } from '@/lib/area-setup'
import { type ErrorsState, sortIssues } from '@/lib/errors'
import { type ErrorsSetup, errorsSetup } from '@/lib/errors-setup'
import { type ScopeSource, scopeSources } from '@/lib/source-scope'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'
import { payingCustomers } from './customers'

type Project = Awaited<ReturnType<typeof listProjects>>[number]

export interface IssueRow extends IssueRecord {
  product: { name: string; slug: string }
  source: string | null
  events: number
  people: number
  /** Events per hour of the last 24 hours. */
  spark: number[]
  /** Behind an open Error spike. */
  spike: boolean
  /** Customers it hit in the period (the `customer` tag), and how many of them paid. */
  customers: number
  paying: number
}

export interface ProductSetup extends ErrorsSetup {
  product: { id: string; name: string; slug: string }
  /** The issue seen last, of any age and status. */
  last: { id: string; type: string; value: string; lastSeen: Date } | null
  /** Sources set to send errors. */
  errorSources: { id: string; name: string }[]
}

export interface ErrorsData {
  period: TrafficPeriod
  timeZone: string
  projects: Project[]
  /** Products in scope with a source, or that sent an error: "6 send errors". */
  sending: number
  totals: ErrorTotals & { newIssues: number }
  previous: ErrorTotals & { newIssues: number }
  series: ErrorPoint[]
  previousSeries: ErrorPoint[]
  counts: Record<IssueTab, number>
  issues: IssueRow[]
  /** Issues in the tab before "Load more". */
  total: number
  /** False when ClickHouse did not answer. */
  complete: boolean
  /** Where each product in scope stands on Errors, the quickest to finish first. */
  setup: ProductSetup[]
  /** Sources of the products in scope, for the source filter. */
  sources: ScopeSource[]
  /** The source the list is filtered to, when it belongs to the scope. */
  source: ScopeSource | null
  /** Errors per release in the period, the newest release first. */
  releases: ReleaseRow[]
}

export interface ReleaseRow {
  product: { name: string; slug: string }
  release: string
  events: number
  people: number
  issues: number
  /** Issues that started in the release. */
  started: number
  /** Unresolved issues that came back in it. */
  back: number
  firstSeen: Date
}

/** Issues named on an open Error spike of the organization. */
export async function spikingIssues(orgId: string): Promise<Set<string>> {
  const open = await listOpenIncidents(services().db, orgId)
  const ids = new Set<string>()
  for (const incident of open) {
    if (incident.kind !== 'error_spike') continue
    const issues = (incident.data as { issues?: { id?: unknown }[] } | null)?.issues ?? []
    for (const issue of issues) if (typeof issue.id === 'string') ids.add(issue.id)
  }
  return ids
}

const EMPTY: ErrorTotals = { events: 0, issues: 0, people: 0 }

/** Everything the Errors list shows, for every product (null), a group or one product. */
export async function loadErrors(
  orgId: string,
  userId: string,
  projectIds: string[] | null,
  state: ErrorsState,
  now = new Date(),
): Promise<ErrorsData> {
  const { db, clickhouse } = services()
  const [settings, allProjects, sources, spiking, areas] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOrgSources(db, orgId),
    spikingIssues(orgId),
    listOrgAreas(db, orgId),
  ])
  const timeZone = settings.timeZone
  const period = trafficPeriod(state.period, now, timeZone)
  const projects = allProjects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const ids = projects.map((p) => p.id)
  const byId = new Map(projects.map((p) => [p.id, p]))
  const { sources: inScope, source } = scopeSources(sources, projects, state.source)
  const scope = {
    orgId,
    projectIds: ids,
    sourceIds: source ? [source.id] : [],
    from: period.from,
    to: period.to,
    timeZone,
  }
  const previousScope = { ...scope, ...period.previous }
  const day = { ...scope, from: new Date(now.getTime() - 86_400_000), to: now }

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })

  const [totals, before, series, previousSeries, newNow, newBefore, counts, records, last] =
    await Promise.all([
      safe(() => errorTotals(clickhouse, scope), EMPTY),
      safe(() => errorTotals(clickhouse, previousScope), EMPTY),
      safe(() => errorSeries(clickhouse, scope, period.bucket), []),
      safe(() => errorSeries(clickhouse, previousScope, period.bucket), []),
      countNewIssues(db, orgId, ids, period.from, period.to),
      countNewIssues(db, orgId, ids, period.previous.from, period.previous.to),
      countIssues(db, orgId, ids, period.from, userId),
      listIssues(db, orgId, { projectIds: ids, tab: state.tab, since: period.from, userId }),
      lastIssues(db, orgId, ids),
    ])
  const [stats, sparks, hit, paid, releaseRows, inRelease] = await Promise.all([
    safe(() => issueStats(clickhouse, scope, 24), new Map()),
    safe(() => issueStats(clickhouse, day, 24), new Map()),
    safe(() => issueAccounts(clickhouse, scope), []),
    safe(
      () => payingCustomers(orgId, ids, now),
      () => false,
    ),
    safe(() => releaseStats(clickhouse, scope), []),
    state.release
      ? safe(() => releaseIssueIds(clickhouse, scope, state.release ?? ''), new Set<string>())
      : null,
  ])
  const releaseCounts = await releaseIssueCounts(db, orgId, ids, [
    ...new Set(releaseRows.map((r) => r.release)),
  ])
  const releases: ReleaseRow[] = releaseRows.map((r) => {
    const product = byId.get(r.projectId)
    const counts = releaseCounts.get(`${r.projectId}:${r.release}`)
    return {
      product: { name: product?.name ?? '', slug: product?.slug ?? '' },
      release: r.release,
      events: r.events,
      people: r.people,
      issues: r.issues,
      started: counts?.started ?? 0,
      back: counts?.back ?? 0,
      firstSeen: r.firstSeen,
    }
  })
  const customersOf = new Map<string, { customers: number; paying: number }>()
  for (const h of hit) {
    const entry = customersOf.get(h.issueId) ?? { customers: 0, paying: 0 }
    entry.customers += 1
    if (paid(h.projectId, h.account)) entry.paying += 1
    customersOf.set(h.issueId, entry)
  }

  const sourceName = new Map(sources.map((s) => [s.id, s.name]))
  const rows: IssueRow[] = records.map((issue) => {
    const s = stats.get(issue.id)
    const product = byId.get(issue.project_id)
    return {
      ...issue,
      product: { name: product?.name ?? '', slug: product?.slug ?? '' },
      source: sourceName.get(s?.source ?? sparks.get(issue.id)?.source ?? '') ?? null,
      events: s?.events ?? 0,
      people: s?.people ?? 0,
      spark: sparks.get(issue.id)?.spark ?? Array(24).fill(0),
      spike: spiking.has(issue.id),
      customers: customersOf.get(issue.id)?.customers ?? 0,
      paying: customersOf.get(issue.id)?.paying ?? 0,
    }
  })
  // One source: the issues it sent in the period (issues belong to the product).
  // A range that ended before now: only the issues seen in it.
  const ended = period.to.getTime() < now.getTime()
  const seen = source || ended ? rows.filter((issue) => stats.has(issue.id)) : rows
  const sorted = sortIssues(
    inRelease ? seen.filter((issue) => inRelease.has(issue.id)) : seen,
    state.sort,
  )
  const sendingIds = new Set(
    sources.filter((s) => s.areas.includes('errors')).map((s) => s.project_id),
  )
  for (const issue of records) sendingIds.add(issue.project_id)
  const setup = projects
    .map((p) => ({
      product: { id: p.id, name: p.name, slug: p.slug },
      last: last.get(p.id) ?? null,
      errorSources: sources
        .filter((s) => s.project_id === p.id && s.areas.includes('errors'))
        .map((s) => ({ id: s.id, name: s.name })),
      ...errorsSetup({
        sources: sources.filter((s) => s.project_id === p.id),
        hadIssue: last.has(p.id),
        dismissed: areas.get(p.id)?.get('errors') === 'dismissed',
      }),
    }))
    .sort((a, b) => SETUP_ORDER[a.state] - SETUP_ORDER[b.state])

  return {
    period,
    timeZone,
    projects,
    sending: projects.filter((p) => sendingIds.has(p.id)).length,
    // New issues are counted per product; for one source, those it sent first seen in the period.
    totals: {
      ...totals,
      newIssues: source ? sorted.filter((i) => i.first_seen >= period.from).length : newNow,
    },
    previous: { ...before, newIssues: source ? 0 : newBefore },
    series,
    previousSeries,
    counts,
    issues: sorted.slice(0, state.show),
    total: sorted.length,
    complete,
    setup,
    sources: inScope,
    source,
    releases,
  }
}

export interface IssueData {
  issue: IssueRecord
  product: Project
  source: { name: string; platform: string } | null
  event: ErrorEvent | null
  /** Events and people of the last 30 days. */
  stats: { events: number; people: number }
  series: ErrorPoint[]
  facets: Record<IssueFacet, Share[]>
  timeZone: string
  /** Behind an open Error spike. */
  spike: boolean
  /** Customers it hit in the last 30 days, the paying ones first. */
  customers: { id: string; name: string | null; events: number; paying: boolean }[]
  complete: boolean
}

/** One issue's page: its record, the last 30 days, who it hits and one event. */
export async function loadIssue(
  orgId: string,
  issueId: string,
  eventId: string | undefined,
  now = new Date(),
): Promise<IssueData | null> {
  const { db, clickhouse } = services()
  const issue = await getIssue(db, orgId, issueId)
  if (!issue) return null
  const [settings, projects, sources, spiking] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOrgSources(db, orgId),
    spikingIssues(orgId),
  ])
  const product = projects.find((p) => p.id === issue.project_id)
  if (!product) return null
  const timeZone = settings.timeZone
  const scope = {
    orgId,
    projectIds: [product.id],
    from: new Date(now.getTime() - 30 * 86_400_000),
    to: now,
    timeZone,
  }
  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const [event, stats, series, facets] = await Promise.all([
    safe(() => issueEvent(clickhouse, orgId, issue.id, eventId), null),
    safe(() => issueStats(clickhouse, scope, 1), new Map()),
    safe(() => errorSeries(clickhouse, scope, 'day', issue.id), []),
    safe(() => issueFacets(clickhouse, scope, issue.id), {
      browser: [],
      release: [],
      path: [],
      country: [],
    } as unknown as Record<IssueFacet, Share[]>),
  ])
  const [hit, paid, names, posthogNames] = await Promise.all([
    safe(() => issueAccounts(clickhouse, scope, [issue.id], 50), []),
    safe(
      () => payingCustomers(orgId, [product.id], now),
      () => false,
    ),
    safe(() => customerNames(clickhouse, scope), new Map<string, string>()),
    safe(() => groupNames(clickhouse, scope), new Map<string, string>()),
  ])
  const customers = hit
    .map((h) => ({
      id: h.account,
      name:
        names.get(`${h.projectId}:${h.account}`) ??
        posthogNames.get(`${h.projectId}:${h.account}`) ??
        null,
      events: h.events,
      paying: paid(h.projectId, h.account),
    }))
    .sort((a, b) => Number(b.paying) - Number(a.paying) || b.events - a.events)
  const source = event ? sources.find((s) => s.id === event.source_id) : undefined
  const s = stats.get(issue.id)
  return {
    issue,
    product,
    source: source ? { name: source.name, platform: source.platform } : null,
    event,
    stats: { events: s?.events ?? 0, people: s?.people ?? 0 },
    series,
    facets,
    timeZone,
    spike: spiking.has(issue.id),
    customers,
    complete,
  }
}
