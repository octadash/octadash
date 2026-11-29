import {
  type EventBreakdown,
  type EventProperty,
  eventBreakdown,
  eventProperties,
  getOrganizationSettings,
  listEventAlerts,
  listKeyEvents,
  listOrgSources,
  listProjects,
} from '@octadash/db'
import { type ScopeSource, scopeSources } from '@/lib/source-scope'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import type { UsageEventState } from '@/lib/usage-event'
import { services } from './context'

export interface UsageEventData {
  timeZone: string
  period: TrafficPeriod
  projects: { id: string; name: string; slug: string }[]
  sources: ScopeSource[]
  source: ScopeSource | null
  breakdown: EventBreakdown
  properties: EventProperty[]
  /** Marked as a key event in at least one product of the scope. */
  key: boolean
  /** Event alerts on this event that watch the scope. */
  alerts: number
  /** False when a query failed: the numbers may be short. */
  complete: boolean
}

const EMPTY: EventBreakdown = { count: 0, people: 0, values: [], other: null, lines: [] }

/** One event of the scope, filtered and split as the address says. */
export async function loadUsageEvent(
  orgId: string,
  projectIds: string[] | null,
  state: UsageEventState,
  now = new Date(),
): Promise<UsageEventData> {
  const { db, clickhouse } = services()
  const [settings, allProjects, sources] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOrgSources(db, orgId),
  ])
  const timeZone = settings.timeZone
  const period = trafficPeriod(state.period, now, timeZone)
  const projects = allProjects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const ids = projects.map((p) => p.id)
  const { sources: inScope, source } = scopeSources(sources, projects, state.source)
  const scope = {
    orgId,
    projectIds: ids,
    sourceIds: source ? [source.id] : [],
    from: period.from,
    to: period.to,
    timeZone,
  }
  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const [breakdown, properties, keys, alerts] = await Promise.all([
    safe(
      () =>
        eventBreakdown(
          clickhouse,
          scope,
          { event: state.name, filters: state.filters, by: state.by },
          period.bucket,
        ),
      EMPTY,
    ),
    safe(() => eventProperties(clickhouse, scope, state.name), []),
    listKeyEvents(db, orgId, ids),
    listEventAlerts(db, orgId),
  ])
  return {
    timeZone,
    period,
    projects: projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug })),
    sources: inScope,
    source,
    breakdown,
    properties,
    key: keys.some((k) => k.event === state.name),
    alerts: alerts.filter(
      (a) => a.event === state.name && (a.projectId === null || ids.includes(a.projectId)),
    ).length,
    complete,
  }
}
