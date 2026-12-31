import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './clickhouse/client'
import { toClickHouseTime } from './clickhouse/events'
import { metricCatalog, metricSeries, metricValues } from './clickhouse/metric-queries'
import { insertMetrics, type MetricRow } from './clickhouse/metrics'
import { migrateClickHouse } from './clickhouse/migrate'
import { createDb } from './client'
import {
  deleteMetricAlert,
  listMetricAlerts,
  type MetricAlertInput,
  saveMetricAlert,
} from './metric-alerts'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000005c1'

const input: MetricAlertInput = {
  projectId: null,
  name: 'Queue too long',
  metric: 'queue.size',
  filters: [],
  agg: 'min',
  groupBy: 'queue',
  comparison: 'above',
  threshold: 1000,
  windowMinutes: 10,
  level: 'emergency',
  enabled: true,
}

describe.skipIf(!url)('metric alerts (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('metric_alert').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Metric Shop' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('metric_alert').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('saves, lists by product, switches off and deletes', async () => {
    const all = await saveMetricAlert(db, org, input, null)
    const own = await saveMetricAlert(
      db,
      org,
      {
        ...input,
        name: 'CPU high',
        metric: 'cpu',
        agg: 'avg',
        groupBy: null,
        projectId: product,
        filters: [{ property: 'service', op: 'is', value: 'api' }],
      },
      null,
    )
    expect(own).toBeTruthy()
    const listed = await listMetricAlerts(db, org, product)
    expect(listed.map((a) => a.name)).toEqual(['CPU high', 'Queue too long'])
    expect(listed[0]?.filters).toEqual([{ property: 'service', op: 'is', value: 'api' }])
    expect(listed[1]?.groupBy).toBe('queue')
    await saveMetricAlert(db, org, { ...input, enabled: false }, null, all ?? '')
    const workerSees = (await listMetricAlerts(db, null)).filter((a) => a.orgId === org)
    expect(workerSees.map((a) => a.name)).toEqual(['CPU high'])
    expect(await deleteMetricAlert(db, org, own ?? '')).toBe(true)
    expect(await saveMetricAlert(db, org, input, null, own ?? '')).toBeNull()
  })
})

describe.skipIf(!chUrl)('metric queries (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(chUrl ?? '')
  const project = '00000000-0000-4000-8000-0000000005c2'
  const T = new Date('2026-11-29T12:00:00Z')
  const scope = {
    orgId: org,
    projectIds: [project],
    from: new Date(T.getTime() - 60 * 60_000),
    to: T,
  }
  const point = (minutes: number, row: Partial<MetricRow>): MetricRow => {
    const at = toClickHouseTime(new Date(T.getTime() + minutes * 60_000))
    return {
      org_id: org,
      project_id: project,
      source_id: '00000000-0000-0000-0000-000000000000',
      timestamp: at,
      start_timestamp: at,
      name: 'queue.size',
      description: '',
      unit: '',
      type: 'gauge',
      temporality: 'unspecified',
      is_monotonic: 0,
      service: 'worker',
      scope: '',
      attributes: {},
      resource: {},
      value: null,
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      // The dates here are fixed: kept long enough for the rows to outlive them.
      retention_days: 3650,
      ...row,
    }
  }
  const counter = { name: 'http.requests', type: 'sum', temporality: 'cumulative', is_monotonic: 1 }
  const histogram = { name: 'http.duration', type: 'histogram', temporality: 'delta', unit: 'ms' }

  beforeAll(async () => {
    await migrateClickHouse(chUrl ?? '')
    await client.command({ query: `DELETE FROM metrics WHERE org_id = '${org}'` })
    await insertMetrics(
      client,
      [
        point(-50, { attributes: { queue: 'a' }, value: 10 }),
        point(-40, { attributes: { queue: 'a' }, value: 20 }),
        point(-30, { attributes: { queue: 'a' }, value: 30 }),
        point(-45, { attributes: { queue: 'b' }, value: 5 }),
        point(-35, { attributes: { queue: 'b' }, value: 7 }),
        // Outside the hour: never read.
        point(-90, { attributes: { queue: 'a' }, value: 999 }),
        // A running total that restarts at -30.
        point(-50, { ...counter, value: 100 }),
        point(-40, { ...counter, value: 150 }),
        point(-30, { ...counter, value: 20 }),
        point(-20, { ...counter, value: 50 }),
        point(-50, { ...histogram, count: 4, sum: 400 }),
        point(-40, { ...histogram, count: 6, sum: 200 }),
      ],
      // metrics deduplicates a repeated block: a fresh token lets the test run again.
      `metric-queries-${Date.now()}`,
    )
  })

  const one = async (name: string, agg: Parameters<typeof metricValues>[3], by?: string) =>
    (await metricValues(client, scope, { name, filters: [] }, agg, by ?? null))
      .map((v) => [v.group, v.value])
      .sort()

  it('reads a level per series, then across series', async () => {
    // The last value of each queue, added up: 30 + 7.
    expect(await one('queue.size', 'last')).toEqual([['', 37]])
    // The average of each queue's average: (20 + 6) / 2.
    expect(await one('queue.size', 'avg')).toEqual([['', 13]])
    expect(await one('queue.size', 'min')).toEqual([['', 5]])
    expect(await one('queue.size', 'max', 'queue')).toEqual([
      ['a', 30],
      ['b', 7],
    ])
    const onlyA = await metricValues(
      client,
      scope,
      { name: 'queue.size', filters: [{ property: 'queue', op: 'is', value: 'a' }] },
      'max',
    )
    expect(onlyA.map((v) => v.value)).toEqual([30])
  })

  it('turns a running total into increases, a restart counted from zero', async () => {
    // 150 - 100, then the restart's 20, then 50 - 20.
    expect(await one('http.requests', 'increase')).toEqual([['', 100]])
    const [rate] = await metricValues(client, scope, { name: 'http.requests', filters: [] }, 'rate')
    expect(rate?.value).toBeCloseTo(100 / 3600, 6)
  })

  it('reads a distribution as its average and how many were measured', async () => {
    expect(await one('http.duration', 'dist_avg')).toEqual([['', 60]])
    expect(await one('http.duration', 'count')).toEqual([['', 10]])
  })

  it('draws a level over time, one line per group', async () => {
    const points = await metricSeries(
      client,
      scope,
      { name: 'queue.size', filters: [] },
      'last',
      600,
      'queue',
    )
    const a = points.filter((p) => p.group === 'a').map((p) => [p.at.toISOString(), p.value])
    expect(a).toEqual([
      ['2026-11-29T11:10:00.000Z', 10],
      ['2026-11-29T11:20:00.000Z', 20],
      ['2026-11-29T11:30:00.000Z', 30],
    ])
  })

  it('lists each metric with its kind and keys', async () => {
    const catalog = await metricCatalog(client, scope)
    const kinds = Object.fromEntries(catalog.map((m) => [m.name, m.kind]))
    expect(kinds).toEqual({
      'queue.size': 'gauge',
      'http.requests': 'counter',
      'http.duration': 'distribution',
    })
    expect(catalog.find((m) => m.name === 'queue.size')?.keys).toEqual(['queue'])
    expect(catalog.find((m) => m.name === 'http.duration')?.unit).toBe('ms')
  })

  afterAll(async () => {
    await client.command({ query: `DELETE FROM metrics WHERE org_id = '${org}'` })
    await client.close()
  })
})
