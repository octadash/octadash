import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { NO_SOURCE } from './events'
import { insertLogs, type LogRow } from './logs'
import { migrateClickHouse } from './migrate'
import { insertSpans, type SpanRow } from './spans'
import {
  getTrace,
  listTraces,
  nanosOf,
  outboundCalls,
  traceEndpoints,
  traceHealthChecks,
} from './traces'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007a1'
// Yesterday, in UTC: rows older than their 14 days of retention are dropped
// on insert, so a fixed date stops working two weeks after it is written.
const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
const NEXT = new Date(Date.now()).toISOString().slice(0, 10)

describe('nanosOf', () => {
  it('reads the worker time with nanoseconds', () => {
    expect(nanosOf('1970-01-01 00:00:01.000000002')).toBe(1_000_000_002n)
    expect(nanosOf('1970-01-01 00:00:01.5')).toBe(1_500_000_000n)
    expect(nanosOf('nonsense')).toBe(0n)
  })
})

describe.skipIf(!chUrl)('traces (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  // A new product each run: ClickHouse drops a block it already took.
  const project = crypto.randomUUID()
  const slow = `${'a'.repeat(31)}1`
  const fast = `${'b'.repeat(31)}2`
  const health = `${'c'.repeat(31)}3`
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date(`${DAY}T00:00:00Z`),
    to: new Date(`${NEXT}T00:00:00Z`),
  }
  const span = (extra: Partial<SpanRow>): SpanRow => ({
    org_id: org,
    project_id: project,
    source_id: NO_SOURCE,
    timestamp: `${DAY} 12:00:00.000000000`,
    duration_ns: 1_000_000,
    trace_id: slow,
    span_id: '0000000000000001',
    parent_span_id: '',
    trace_state: '',
    name: 'GET /orders',
    kind: 'server',
    service: 'api',
    scope: '',
    scope_version: '',
    status_code: 'unset',
    status_message: '',
    attributes: {},
    resource: {},
    events: '[]',
    links: '[]',
    dropped: 0,
    masked: 0,
    retention_days: 14,
    ...extra,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await insertSpans(
      client,
      [
        span({ duration_ns: 900_000_000, attributes: { 'http.response.status_code': '500' } }),
        span({
          span_id: '0000000000000002',
          parent_span_id: '0000000000000001',
          name: 'SELECT orders',
          kind: 'client',
          timestamp: `${DAY} 12:00:00.100000000`,
          duration_ns: 700_000_000,
          status_code: 'error',
          events: JSON.stringify([
            { time: `${DAY} 12:00:00.200000000`, name: 'exception', attributes: {} },
          ]),
        }),
        span({
          span_id: '0000000000000003',
          parent_span_id: '0000000000000002',
          service: 'worker',
          name: 'process order',
          kind: 'consumer',
          timestamp: `${DAY} 12:00:00.300000000`,
          duration_ns: 50_000_000,
        }),
        span({
          trace_id: fast,
          timestamp: `${DAY} 13:00:00.000000000`,
          duration_ns: 20_000_000,
        }),
        span({
          trace_id: fast,
          span_id: '0000000000000005',
          parent_span_id: '0000000000000001',
          name: 'POST',
          kind: 'client',
          timestamp: `${DAY} 13:00:00.001000000`,
          duration_ns: 15_000_000,
          attributes: {
            'url.full': 'https://api.stripe.example/v1/charges',
            'http.request.method': 'POST',
            'http.response.status_code': '502',
          },
        }),
        span({ trace_id: health, name: 'GET /health', duration_ns: 1_000_000 }),
      ],
      crypto.randomUUID(),
    )
    const line = (body: string): LogRow => ({
      org_id: org,
      project_id: project,
      source_id: NO_SOURCE,
      timestamp: `${DAY} 12:00:00.150000000`,
      observed_at: `${DAY} 12:00:00.150000000`,
      severity_number: 17,
      level: 'error',
      service: 'api',
      body,
      trace_id: slow,
      span_id: '0000000000000002',
      scope: '',
      attributes: {},
      resource: {},
      masked: 0,
      retention_days: 14,
    })
    await insertLogs(client, [line('query timed out')], crypto.randomUUID())
    await client.insert({
      table: 'errors',
      values: [
        {
          org_id: org,
          project_id: project,
          source_id: NO_SOURCE,
          issue_id: '00000000-0000-4000-8000-0000000007a9',
          event_id: 'e1',
          timestamp: `${DAY} 12:00:00.400`,
          received_at: `${DAY} 12:00:00.400`,
          type: 'TimeoutError',
          value: 'query timed out',
          level: 'error',
          trace_id: slow,
        },
      ],
      format: 'JSONEachRow',
    })
  })
  afterAll(async () => {
    await client.close()
  })

  it('groups entry spans into endpoints, the most total time first', async () => {
    const rows = await traceEndpoints(client, { ...scope, hideHealthChecks: true })
    expect(rows.map((r) => [r.service, r.name, r.count, r.errors])).toEqual([
      ['api', 'GET /orders', 2, 1],
      ['worker', 'process order', 1, 0],
    ])
    expect(rows[0]?.maxMs).toBe(900)
    expect(rows[0]?.p99Ms).toBeGreaterThanOrEqual(rows[0]?.p95Ms ?? 0)
    expect(await traceHealthChecks(client, scope)).toBe(1)
  })

  it('groups outgoing calls by where they went, the most total time first', async () => {
    const calls = await outboundCalls(client, scope)
    expect(calls.map((c) => [c.service, c.target, c.type, c.count, c.errors])).toEqual([
      ['api', 'SELECT orders', 'other', 1, 1],
      ['api', 'api.stripe.example', 'http', 1, 1],
    ])
    expect(calls[1]).toMatchObject({ example: 'POST', maxMs: 15, slowestTraceId: fast })
  })

  it('lists requests one per trace, slowest or newest, with what the trace holds', async () => {
    const slowest = await listTraces(
      client,
      { ...scope, hideHealthChecks: true },
      { service: 'api' },
    )
    expect(slowest.map((t) => t.traceId)).toEqual([slow, fast])
    expect(slowest[0]).toMatchObject({
      durationMs: 900,
      httpStatus: 500,
      error: true,
      spans: 3,
      services: 2,
      errorSpans: 1,
    })
    const newest = await listTraces(client, scope, { order: 'newest', service: 'api' })
    expect(newest[0]?.traceId).toBe(fast)
    const errors = await listTraces(client, scope, { errorsOnly: true })
    expect(errors.map((t) => t.traceId)).toEqual([slow])
    const long = await listTraces(client, scope, { minMs: 100 })
    expect(long.map((t) => t.traceId)).toEqual([slow])
  })

  it('reads one trace with its spans, log lines and errors', async () => {
    const trace = await getTrace(client, org, [project], slow, new Date(`${DAY}T12:00:00Z`))
    expect(trace).not.toBeNull()
    expect(trace?.spanCount).toBe(3)
    expect(trace?.durationMs).toBe(900)
    expect(trace?.spans.map((s) => [s.spanId, s.offsetMs, s.durationMs])).toEqual([
      ['0000000000000001', 0, 900],
      ['0000000000000002', 100, 700],
      ['0000000000000003', 300, 50],
    ])
    expect(trace?.spans[1]?.events[0]).toMatchObject({ name: 'exception', offsetMs: 200 })
    expect(trace?.logs.map((l) => l.body)).toEqual(['query timed out'])
    expect(trace?.errors.map((e) => e.type)).toEqual(['TimeoutError'])
    expect(await getTrace(client, org, [project], 'f'.repeat(32))).toBeNull()
    expect(await getTrace(client, org, [project], 'not-a-trace')).toBeNull()
  })
})
