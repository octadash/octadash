import {
  anySpan,
  getOrganizationSettings,
  getTrace,
  listProjects,
  listTraces,
  type OutboundCall,
  outboundCalls,
  type Trace,
  type TraceEndpoint,
  type TraceSummary,
  traceEndpoints,
  traceHealthChecks,
} from '@octadash/db'
import type { PeriodChoice } from '@/lib/period'
import type { TracesState } from '@/lib/traces'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

type Project = Awaited<ReturnType<typeof listProjects>>[number]

export interface TracesData {
  period: TrafficPeriod
  timeZone: string
  endpoints: TraceEndpoint[]
  /** Where the product's services call out to (databases, APIs, queues), the most total time first. */
  calls: OutboundCall[]
  traces: TraceSummary[]
  /** Health check requests hidden from both lists. */
  healthChecks: number
  /** Any span in the last 30 days, so a quiet period is told apart from nothing sent. */
  anySpan: boolean
}

/** The endpoints of one product in the period and the requests the filter picks. */
export async function loadTraces(
  orgId: string,
  projectId: string,
  choice: PeriodChoice,
  state: TracesState,
): Promise<TracesData> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const now = new Date()
  const period = trafficPeriod(choice, now, settings.timeZone)
  const scope = {
    orgId,
    projectIds: [projectId],
    from: period.from,
    to: period.to,
    hideHealthChecks: !state.health,
  }
  const [endpoints, calls, traces, healthChecks, found] = await Promise.all([
    traceEndpoints(clickhouse, scope).catch(() => []),
    outboundCalls(clickhouse, scope, 30).catch(() => []),
    listTraces(clickhouse, scope, {
      service: state.service,
      name: state.name,
      minMs: state.min,
      errorsOnly: state.errors,
      order: state.order,
    }).catch(() => []),
    state.health ? Promise.resolve(0) : traceHealthChecks(clickhouse, scope).catch(() => 0),
    anySpan(clickhouse, orgId, [projectId], new Date(now.getTime() - 30 * 86_400_000)).catch(
      () => false,
    ),
  ])
  return {
    period,
    timeZone: settings.timeZone,
    endpoints,
    calls,
    traces,
    healthChecks,
    anySpan: found,
  }
}

export interface TraceData {
  trace: Trace
  timeZone: string
  /** Every product of the organization: a trace may cross into another one. */
  products: Project[]
}

/**
 * One trace of the organization, wherever its spans landed: a request can
 * start in one product's API and end in another's worker.
 */
export async function loadTrace(
  orgId: string,
  traceId: string,
  around?: Date,
  /** Products the person may see; null = every product. */
  access: string[] | null = null,
): Promise<TraceData | null> {
  const { db, clickhouse } = services()
  const [settings, all] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
  ])
  // Someone limited to some products sees only their spans of a trace.
  const products = access ? all.filter((p) => access.includes(p.id)) : all
  const ids = products.map((p) => p.id)
  const trace =
    (around ? await getTrace(clickhouse, orgId, ids, traceId, around) : null) ??
    (await getTrace(clickhouse, orgId, ids, traceId))
  return trace ? { trace, timeZone: settings.timeZone, products } : null
}
