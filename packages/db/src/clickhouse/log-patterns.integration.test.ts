import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { patternId } from './log-pattern'
import { compileLogQuery, parseLogQuery } from './log-query'
import { insertLogs, type LogRow, logPatterns, logRates, searchLogs } from './logs'
import { migrateClickHouse } from './migrate'

const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000007b1'

describe.skipIf(!chUrl)('log patterns, requests and rates (needs CLICKHOUSE_URL)', () => {
  const client = chUrl ? createClickHouse(chUrl) : (undefined as never)
  // A new product each run: ClickHouse drops a block it already took.
  const project = crypto.randomUUID()
  const source = crypto.randomUUID()
  const now = new Date()
  const iso = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '000000')
  const minutesAgo = (m: number) => iso(now.getTime() - m * 60_000)
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date(now.getTime() - 3_600_000),
    to: new Date(now.getTime() + 60_000),
  }
  const line = (body: string, extra: Partial<LogRow> = {}): LogRow => ({
    org_id: org,
    project_id: project,
    source_id: source,
    timestamp: minutesAgo(5),
    observed_at: minutesAgo(5).slice(0, 23),
    severity_number: 9,
    level: 'info',
    service: 'api',
    body,
    trace_id: '',
    span_id: '',
    scope: '',
    attributes: {},
    resource: {},
    masked: 0,
    retention_days: 14,
    ...extra,
  })

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    const rows: LogRow[] = [
      line('GET /orders 200 in 12ms', { attributes: { request_id: 'req-1' } }),
      line('GET /orders 200 in 48ms', { attributes: { request_id: 'req-2' } }),
      line('GET /orders 200 in 7ms'),
      line('payment 4411 failed', {
        level: 'error',
        severity_number: 17,
        attributes: { 'http.request.header.x-request-id': '["req-1"]' },
      }),
    ]
    // The same time of day on 4 of the 7 days before: 2 lines each, none an error.
    for (const d of [1, 2, 3, 4]) {
      const at = now.getTime() - d * 86_400_000 - 5 * 60_000
      rows.push(line('tick', { timestamp: iso(at), observed_at: iso(at).slice(0, 23) }))
      rows.push(line('tick', { timestamp: iso(at + 1000), observed_at: iso(at).slice(0, 23) }))
    }
    await insertLogs(client, rows, crypto.randomUUID())
  })
  afterAll(async () => {
    await client.close()
  })

  it('groups lines by pattern, with the id the ingest computes', async () => {
    const patterns = await logPatterns(client, scope, compileLogQuery([]))
    expect(patterns.map((p) => [p.id, p.count, p.errors])).toEqual([
      [patternId('GET /orders 200 in 12ms'), 3, 0],
      [patternId('payment 4411 failed'), 1, 1],
    ])
    expect(patterns[0]?.sourceIds).toEqual([source])
    expect(patterns[0]?.services).toEqual(['api'])
  })

  it('finds and hides a pattern from the search box', async () => {
    const id = patternId('GET /orders 200 in 12ms')
    const only = await searchLogs(client, scope, compileLogQuery(parseLogQuery(`pattern:${id}`)), {
      limit: 10,
    })
    expect(only).toHaveLength(3)
    const hidden = await searchLogs(
      client,
      scope,
      compileLogQuery(parseLogQuery(`-pattern:${id}`)),
      { limit: 10 },
    )
    expect(hidden.map((l) => l.body)).toEqual(['payment 4411 failed'])
  })

  it('takes every line of a request, whatever attribute carries its id', async () => {
    const lines = await searchLogs(client, scope, compileLogQuery(parseLogQuery('request:req-1')), {
      limit: 10,
    })
    expect(lines.map((l) => l.body).sort()).toEqual([
      'GET /orders 200 in 12ms',
      'payment 4411 failed',
    ])
  })

  it('reads the lines of the window against the same time on the days before', async () => {
    const rates = await logRates(client, now, 15)
    const mine = rates.find((r) => r.projectId === project)
    expect(mine).toMatchObject({ orgId: org, count: 4, errors: 1, days: 4, normalErrorShare: 0 })
    // 8 lines in 7 hours around this time: 8 × 15 / 420 in a 15 minute window.
    expect(mine?.normal).toBeCloseTo((8 * 15) / 420, 5)
  })
})
