import type { ClickHouseClient } from '@clickhouse/client'
import { ISO_TIMES } from './buckets'
import { toClickHouseTime } from './events'
import { HEALTH_PATHS, type LogLine, traceLogs } from './logs'

/**
 * Reading traces back: the endpoints of a product and how slow they are, the
 * slowest (or newest) requests, and one trace whole with the log lines and
 * errors that carry its id. A request is its entry span: the root of the
 * trace, or a server or consumer span (where one service took the request
 * from another), so a trace that crosses three services counts once per
 * service it entered.
 */
export interface TraceScope {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
  /** Leave out health checks: GET /health and the uptime monitor's requests. */
  hideHealthChecks?: boolean
}

const ENTRY = `(parent_span_id = '' OR kind IN ('server', 'consumer'))`

const HEALTH_PATH = `/(api/)?(${HEALTH_PATHS.join('|')})/?([?#]\\S*)?`
/** A span is a health check by its name ("GET /health"), its path or the monitor's User-Agent. */
const SPAN_HEALTH = `(match(name, {healthName:String})
  OR match(attributes['url.path'], {healthPath:String})
  OR match(attributes['http.target'], {healthPath:String})
  OR match(attributes['http.route'], {healthPath:String})
  OR position(attributes['user_agent.original'], 'OctadashUptime') > 0
  OR position(attributes['http.user_agent'], 'OctadashUptime') > 0)`

const IN_PERIOD = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
  AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`

function inScope(scope: TraceScope) {
  return scope.hideHealthChecks ? `${IN_PERIOD} AND NOT ${SPAN_HEALTH}` : IN_PERIOD
}

function scopeParams(scope: TraceScope) {
  return {
    org: scope.orgId,
    projects: scope.projectIds,
    from: toClickHouseTime(scope.from),
    to: toClickHouseTime(scope.to),
    healthName: `(?i)^(GET|HEAD)\\s+${HEALTH_PATH}$`,
    healthPath: `(?i)^${HEALTH_PATH}$`,
  }
}

const toIso = (value: string) => (value.endsWith('Z') ? value : `${value}Z`)
const ms = (ns: string | number) => Number(ns) / 1e6

/** The HTTP status of a span, from the current or the older attribute name. */
const HTTP_STATUS = `toUInt16OrZero(if(attributes['http.response.status_code'] != '',
  attributes['http.response.status_code'], attributes['http.status_code']))`

/** One endpoint (an entry span name of a service) and how its requests went. */
export interface TraceEndpoint {
  projectId: string
  service: string
  name: string
  count: number
  /** Requests whose entry span ended in error or answered 5xx. */
  errors: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  maxMs: number
  /** Every request's time added up: what to speed up first. */
  totalMs: number
}

const ENTRY_ERROR = `(status_code = 'error' OR ${HTTP_STATUS} >= 500)`

/** Endpoints of the period, the ones taking the most time in all first. */
export async function traceEndpoints(
  client: ClickHouseClient,
  scope: TraceScope,
  limit = 100,
): Promise<TraceEndpoint[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, service, name,
        count() AS n,
        countIf(${ENTRY_ERROR}) AS errors,
        quantile(0.5)(duration_ns) AS p50,
        quantile(0.95)(duration_ns) AS p95,
        quantile(0.99)(duration_ns) AS p99,
        max(duration_ns) AS longest,
        sum(duration_ns) AS total
      FROM spans
      WHERE ${inScope(scope)} AND ${ENTRY}
      GROUP BY project, service, name
      ORDER BY total DESC
      LIMIT {limit:UInt32}`,
    query_params: { ...scopeParams(scope), limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    service: string
    name: string
    n: string
    errors: string
    p50: number
    p95: number
    p99: number
    longest: string
    total: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    service: r.service,
    name: r.name,
    count: Number(r.n),
    errors: Number(r.errors),
    p50Ms: ms(r.p50),
    p95Ms: ms(r.p95),
    p99Ms: ms(r.p99),
    maxMs: ms(r.longest),
    totalMs: ms(r.total),
  }))
}

/**
 * Where an outgoing call went: the database (system and host or name), the
 * host of the address it called, the peer service, or the span's name.
 */
const CALL_TARGET = `multiIf(
  attributes['db.system'] != '', concat(attributes['db.system'],
    multiIf(attributes['server.address'] != '', concat(' · ', attributes['server.address']),
      attributes['db.name'] != '', concat(' · ', attributes['db.name']), '')),
  attributes['server.address'] != '', attributes['server.address'],
  attributes['net.peer.name'] != '', attributes['net.peer.name'],
  attributes['peer.service'] != '', attributes['peer.service'],
  domain(attributes['url.full']) != '', domain(attributes['url.full']),
  domain(attributes['http.url']) != '', domain(attributes['http.url']),
  name)`

/** One place a service calls out to (a database, an API, a queue) and how those calls went. */
export interface OutboundCall {
  projectId: string
  /** The service that made the calls. */
  service: string
  target: string
  /** A database, an HTTP call, a message sent to a queue, or another call. */
  type: 'database' | 'http' | 'queue' | 'other'
  /** The most frequent operation ("SELECT orders", "POST /v1/charges"). */
  example: string
  count: number
  /** Calls that ended in error or answered 5xx. */
  errors: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  maxMs: number
  totalMs: number
  /** The slowest call, to open its trace. */
  slowestTraceId: string
}

/**
 * Calls from the products' services to other places (client and producer
 * spans), grouped by where they went, the ones taking the most time first.
 * Slow outbound calls are the usual reason an endpoint is slow.
 */
export async function outboundCalls(
  client: ClickHouseClient,
  scope: TraceScope,
  limit = 50,
): Promise<OutboundCall[]> {
  if (scope.projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, service, ${CALL_TARGET} AS target,
        multiIf(any(attributes['db.system']) != '', 'database',
          any(kind) = 'producer' OR any(attributes['messaging.system']) != '', 'queue',
          any(attributes['http.request.method']) != '' OR any(attributes['http.method']) != '', 'http',
          'other') AS type,
        topK(1)(name)[1] AS example,
        count() AS n,
        countIf(status_code = 'error' OR ${HTTP_STATUS} >= 500) AS errors,
        quantile(0.5)(duration_ns) AS p50,
        quantile(0.95)(duration_ns) AS p95,
        quantile(0.99)(duration_ns) AS p99,
        max(duration_ns) AS longest,
        sum(duration_ns) AS total,
        argMax(trace_id, duration_ns) AS slowest
      FROM spans
      WHERE ${inScope(scope)} AND kind IN ('client', 'producer')
      GROUP BY project, service, target
      ORDER BY total DESC
      LIMIT {limit:UInt32}`,
    query_params: { ...scopeParams(scope), limit },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    service: string
    target: string
    type: OutboundCall['type']
    example: string
    n: string
    errors: string
    p50: number
    p95: number
    p99: number
    longest: string
    total: string
    slowest: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    service: r.service,
    target: r.target,
    type: r.type,
    example: r.example,
    count: Number(r.n),
    errors: Number(r.errors),
    p50Ms: ms(r.p50),
    p95Ms: ms(r.p95),
    p99Ms: ms(r.p99),
    maxMs: ms(r.longest),
    totalMs: ms(r.total),
    slowestTraceId: r.slowest,
  }))
}

export interface TraceFilter {
  service?: string | null
  name?: string | null
  /** Only requests at least this long. */
  minMs?: number | null
  errorsOnly?: boolean
  order?: 'slowest' | 'newest'
}

/** One request, as the list shows it. */
export interface TraceSummary {
  traceId: string
  projectId: string
  service: string
  name: string
  /** ISO 8601 with nanoseconds. */
  start: string
  durationMs: number
  status: string
  httpStatus: number | null
  error: boolean
  /** Spans of the whole trace and the services they came from. */
  spans: number
  services: number
  /** Spans in error anywhere in the trace. */
  errorSpans: number
}

/** The slowest (or newest) requests of the period, one per trace. */
export async function listTraces(
  client: ClickHouseClient,
  scope: TraceScope,
  filter: TraceFilter = {},
  limit = 50,
): Promise<TraceSummary[]> {
  if (scope.projectIds.length === 0) return []
  const where = [
    filter.service != null ? 'service = {service:String}' : '',
    filter.name != null ? 'name = {name:String}' : '',
    filter.minMs ? 'duration_ns >= {minNs:UInt64}' : '',
    filter.errorsOnly ? ENTRY_ERROR : '',
  ]
    .filter(Boolean)
    .map((w) => `AND ${w}`)
    .join(' ')
  const order = filter.order === 'newest' ? 'timestamp DESC' : 'duration_ns DESC'
  const result = await client.query({
    query: `
      SELECT trace_id, toString(project_id) AS project, service, name, timestamp, duration_ns,
        status_code, ${HTTP_STATUS} AS http, ${ENTRY_ERROR} AS failed
      FROM spans
      WHERE ${inScope(scope)} AND ${ENTRY} AND trace_id != '' ${where}
      ORDER BY ${order}
      LIMIT 1 BY trace_id
      LIMIT {limit:UInt32}`,
    query_params: {
      ...scopeParams(scope),
      service: filter.service ?? undefined,
      name: filter.name ?? undefined,
      minNs: filter.minMs ? Math.round(filter.minMs * 1e6) : undefined,
      limit,
    },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    trace_id: string
    project: string
    service: string
    name: string
    timestamp: string
    duration_ns: string
    status_code: string
    http: number
    failed: number
  }>()
  if (rows.length === 0) return []
  const counts = await traceCounts(
    client,
    scope,
    rows.map((r) => r.trace_id),
  )
  return rows.map((r) => {
    const count = counts.get(r.trace_id)
    return {
      traceId: r.trace_id,
      projectId: r.project,
      service: r.service,
      name: r.name,
      start: toIso(r.timestamp),
      durationMs: ms(r.duration_ns),
      status: r.status_code,
      httpStatus: Number(r.http) || null,
      error: Number(r.failed) === 1,
      spans: count?.spans ?? 1,
      services: count?.services ?? 1,
      errorSpans: count?.errors ?? 0,
    }
  })
}

/** Spans, services and spans in error of each trace, read around the period. */
async function traceCounts(client: ClickHouseClient, scope: TraceScope, traceIds: string[]) {
  const result = await client.query({
    query: `
      SELECT trace_id, count() AS spans, uniq(service) AS services,
        countIf(status_code = 'error') AS errors
      FROM spans
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {from:DateTime64(3, 'UTC')} - INTERVAL 1 HOUR
        AND timestamp < {to:DateTime64(3, 'UTC')} + INTERVAL 1 HOUR
        AND trace_id IN {ids:Array(String)}
      GROUP BY trace_id`,
    query_params: { ...scopeParams(scope), ids: traceIds },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    trace_id: string
    spans: string
    services: string
    errors: string
  }>()
  return new Map(
    rows.map((r) => [
      r.trace_id,
      { spans: Number(r.spans), services: Number(r.services), errors: Number(r.errors) },
    ]),
  )
}

/** Health check requests the period has: what the lists hide by default. */
export async function traceHealthChecks(
  client: ClickHouseClient,
  scope: TraceScope,
): Promise<number> {
  if (scope.projectIds.length === 0) return 0
  const result = await client.query({
    query: `SELECT count() AS n FROM spans WHERE ${IN_PERIOD} AND ${ENTRY} AND ${SPAN_HEALTH}`,
    query_params: scopeParams(scope),
    format: 'JSONEachRow',
  })
  const [row] = await result.json<{ n: string }>()
  return Number(row?.n ?? 0)
}

/** Whether a product sent any span since `since`, to tell "nothing yet" from a quiet period. */
export async function anySpan(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  since: Date,
): Promise<boolean> {
  if (projectIds.length === 0) return false
  const result = await client.query({
    query: `SELECT 1 AS found FROM spans
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
        AND timestamp >= {from:DateTime64(3, 'UTC')}
      LIMIT 1`,
    query_params: { org: orgId, projects: projectIds, from: toClickHouseTime(since) },
    format: 'JSONEachRow',
  })
  return (await result.json()).length > 0
}

export interface SpanEvent {
  /** From the start of the trace. */
  offsetMs: number
  name: string
  attributes: Record<string, unknown>
}

/** One span of a trace, as the waterfall shows it. */
export interface TraceSpan {
  projectId: string
  sourceId: string
  spanId: string
  parentSpanId: string
  name: string
  kind: string
  service: string
  scope: string
  /** ISO 8601 with nanoseconds. */
  start: string
  /** From the start of the trace's first span. */
  offsetMs: number
  durationMs: number
  status: string
  statusMessage: string
  attributes: Record<string, string>
  resource: Record<string, string>
  events: SpanEvent[]
  links: { traceId: string; spanId: string }[]
  dropped: number
  masked: number
}

/** An error the trace's id is on, linking to its issue. */
export interface TraceError {
  projectId: string
  issueId: string
  eventId: string
  type: string
  value: string
  level: string
  timestamp: string
}

export interface Trace {
  traceId: string
  /** ISO 8601 with nanoseconds: the start of the first span. */
  start: string
  /** From the first start to the last end. */
  durationMs: number
  spans: TraceSpan[]
  /** All the trace has; more than `spans` when it was cut at SPAN_LIMIT. */
  spanCount: number
  logs: LogLine[]
  errors: TraceError[]
}

/** Spans one trace page reads. A trace past it shows the first ones and says so. */
export const SPAN_LIMIT = 2000
const DAY_MS = 86_400_000

/** A trace id as OpenTelemetry writes it: 32 hex digits. Sentry's are the same. */
export function isTraceId(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
}

/**
 * One trace whole: its spans by start time, the log lines and the errors that
 * carry its id. `around` (when the request happened, if known) narrows the
 * read to the two days around it.
 */
export async function getTrace(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  traceId: string,
  around?: Date,
): Promise<Trace | null> {
  if (projectIds.length === 0 || !isTraceId(traceId)) return null
  const window = around
    ? `AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}`
    : ''
  const params = {
    org: orgId,
    projects: projectIds,
    trace: traceId,
    from: around ? toClickHouseTime(new Date(around.getTime() - DAY_MS)) : undefined,
    to: around ? toClickHouseTime(new Date(around.getTime() + DAY_MS)) : undefined,
    limit: SPAN_LIMIT,
  }
  const where = `org_id = {org:UUID} AND project_id IN {projects:Array(UUID)}
    AND trace_id = {trace:String} ${window}`
  const [spansResult, countResult] = await Promise.all([
    client.query({
      query: `
        SELECT toString(project_id) AS project, toString(source_id) AS source, span_id,
          parent_span_id, name, kind, service, scope, timestamp,
          toString(toUnixTimestamp64Nano(timestamp)) AS start_ns, duration_ns, status_code,
          status_message, attributes, resource, events, links, dropped, masked
        FROM spans
        WHERE ${where}
        ORDER BY timestamp
        LIMIT {limit:UInt32}`,
      query_params: params,
      clickhouse_settings: ISO_TIMES,
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT count() AS n,
          toString(min(toUnixTimestamp64Nano(timestamp))) AS first_ns,
          toString(max(toUnixTimestamp64Nano(timestamp) + duration_ns)) AS last_ns
        FROM spans WHERE ${where}`,
      query_params: params,
      format: 'JSONEachRow',
    }),
  ])
  const rows = await spansResult.json<{
    project: string
    source: string
    span_id: string
    parent_span_id: string
    name: string
    kind: string
    service: string
    scope: string
    timestamp: string
    start_ns: string
    duration_ns: string
    status_code: string
    status_message: string
    attributes: Record<string, string>
    resource: Record<string, string>
    events: string
    links: string
    dropped: number
    masked: number
  }>()
  const [count] = await countResult.json<{ n: string; first_ns: string; last_ns: string }>()
  const [logs, errors] = await Promise.all([
    traceLogs(client, orgId, projectIds, traceId),
    traceErrors(client, orgId, projectIds, traceId),
  ])
  if (rows.length === 0 && logs.length === 0 && errors.length === 0) return null
  const first = rows.length > 0 ? BigInt(count?.first_ns ?? rows[0]?.start_ns ?? '0') : 0n
  const last = rows.length > 0 ? BigInt(count?.last_ns ?? '0') : 0n
  const offset = (ns: bigint) => Number(ns - first) / 1e6
  const eventOffset = (time: unknown) => {
    const ns = typeof time === 'string' ? nanosOf(time) : 0n
    return ns > 0n ? offset(ns) : 0
  }
  const spans = rows.map((r): TraceSpan => {
    const startNs = BigInt(r.start_ns)
    return {
      projectId: r.project,
      sourceId: r.source,
      spanId: r.span_id,
      parentSpanId: r.parent_span_id,
      name: r.name,
      kind: r.kind,
      service: r.service,
      scope: r.scope,
      start: toIso(r.timestamp),
      offsetMs: offset(startNs),
      durationMs: ms(r.duration_ns),
      status: r.status_code,
      statusMessage: r.status_message,
      attributes: r.attributes,
      resource: r.resource,
      events: parseList(r.events).map((e) => ({
        offsetMs: eventOffset(e.time),
        name: String(e.name ?? ''),
        attributes: (e.attributes as Record<string, unknown>) ?? {},
      })),
      links: parseList(r.links).map((l) => ({
        traceId: String(l.trace_id ?? ''),
        spanId: String(l.span_id ?? ''),
      })),
      dropped: Number(r.dropped),
      masked: Number(r.masked),
    }
  })
  const start = spans[0]?.start ?? logs[0]?.timestamp ?? errors[0]?.timestamp ?? ''
  return {
    traceId,
    start,
    durationMs: rows.length > 0 ? Number(last - first) / 1e6 : 0,
    spans,
    spanCount: Number(count?.n ?? spans.length),
    logs,
    errors,
  }
}

/** "2026-11-28 12:00:00.123456789" (how the worker writes times) as nanoseconds since 1970. */
export function nanosOf(text: string): bigint {
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z?$/)
  if (!match) return 0n
  const seconds = Date.parse(`${match[1]}T${match[2]}Z`) / 1000
  return BigInt(seconds) * 1_000_000_000n + BigInt((match[3] ?? '').padEnd(9, '0'))
}

function parseList(value: string): Record<string, unknown>[] {
  if (!value) return []
  try {
    const list = JSON.parse(value)
    return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : []
  } catch {
    return []
  }
}

/** Errors whose event carries the trace id, newest first. */
export async function traceErrors(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[],
  traceId: string,
  limit = 100,
): Promise<TraceError[]> {
  if (projectIds.length === 0) return []
  const result = await client.query({
    query: `
      SELECT toString(project_id) AS project, toString(issue_id) AS issue, event_id, type, value,
        level, timestamp
      FROM errors
      WHERE org_id = {org:UUID} AND project_id IN {projects:Array(UUID)} AND trace_id = {trace:String}
      ORDER BY timestamp DESC
      LIMIT {limit:UInt32}`,
    query_params: { org: orgId, projects: projectIds, trace: traceId, limit },
    clickhouse_settings: ISO_TIMES,
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    project: string
    issue: string
    event_id: string
    type: string
    value: string
    level: string
    timestamp: string
  }>()
  return rows.map((r) => ({
    projectId: r.project,
    issueId: r.issue,
    eventId: r.event_id,
    type: r.type,
    value: r.value,
    level: r.level,
    timestamp: toIso(r.timestamp),
  }))
}
