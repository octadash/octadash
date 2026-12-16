import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { metricShifts, rankShifts, type ShiftPoint } from './metric-shifts'
import { insertMetrics, type MetricRow } from './metrics'
import { migrateClickHouse } from './migrate'

describe('rankShifts', () => {
  const p = (name: string, bucket: number, value: number, service = 'api'): ShiftPoint => ({
    name,
    service,
    unit: '',
    bucket,
    value,
  })

  it('ranks by how far the average moved, and keeps a series', () => {
    const shifts = rankShifts(
      [
        p('pool.used', 0, 10),
        p('pool.used', 1, 10),
        p('pool.used', 2, 50),
        p('pool.used', 3, 60),
        p('cpu', 0, 0.4),
        p('cpu', 2, 0.5),
        p('flat', 0, 3),
        p('flat', 3, 3),
        p('only.after', 3, 9),
      ],
      2,
      4,
    )
    expect(shifts.map((s) => s.name)).toEqual(['pool.used', 'cpu'])
    expect(shifts[0]).toMatchObject({ before: 10, during: 55, peak: 60, series: [10, 10, 50, 60] })
    expect(shifts[1]?.series).toEqual([0.4, null, 0.5, null])
  })

  it('puts a metric that went from zero to something first', () => {
    const shifts = rankShifts(
      [p('a', 0, 1), p('a', 1, 5), p('queue', 0, 0), p('queue', 1, 2)],
      1,
      2,
    )
    expect(shifts[0]?.name).toBe('queue')
  })
})

const url = process.env.CLICKHOUSE_URL
const org = '00000000-0000-4000-8000-0000000f5701'
const project = '00000000-0000-4000-8000-0000000f5702'

describe.skipIf(!url)('metricShifts (needs CLICKHOUSE_URL)', () => {
  const client = url ? createClickHouse(url) : (undefined as never)
  beforeAll(async () => {
    await migrateClickHouse(url as string)
  })
  afterAll(async () => {
    await client.close()
  })

  it('reads gauges and distributions around the moment, never counters', async () => {
    const at = new Date('2026-12-10T10:30:00Z')
    const time = (min: number) =>
      `${new Date(at.getTime() + min * 60_000).toISOString().replace('T', ' ').replace('Z', '')}000000`
    const base: Omit<MetricRow, 'name' | 'type' | 'timestamp' | 'value'> = {
      org_id: org,
      project_id: project,
      source_id: '00000000-0000-0000-0000-000000000000',
      start_timestamp: time(-30),
      description: '',
      unit: 'ms',
      temporality: 'unspecified',
      is_monotonic: 0,
      service: 'api',
      scope: '',
      attributes: {},
      resource: {},
      count: 0,
      sum: null,
      min: null,
      max: null,
      bucket_counts: [],
      explicit_bounds: [],
      extra: '',
      flags: 0,
      masked: 0,
      retention_days: 30,
    }
    const rows: MetricRow[] = []
    for (const min of [-25, -15, -5, 2, 8]) {
      rows.push({
        ...base,
        name: 'db.pool.wait',
        type: 'gauge',
        timestamp: time(min),
        value: min < 0 ? 5 : 400,
      })
      rows.push({
        ...base,
        name: 'http.duration',
        type: 'histogram',
        timestamp: time(min),
        value: null,
        count: 2,
        sum: min < 0 ? 200 : 300,
      })
      rows.push({
        ...base,
        name: 'requests',
        type: 'sum',
        is_monotonic: 1,
        timestamp: time(min),
        value: min < 0 ? 10 : 1000,
      })
    }
    await insertMetrics(client, rows)
    const shifts = await metricShifts(client, {
      orgId: org,
      projectId: project,
      from: new Date(at.getTime() - 30 * 60_000),
      at,
      to: new Date(at.getTime() + 15 * 60_000),
    })
    expect(shifts.map((s) => s.name)).toEqual(['db.pool.wait', 'http.duration'])
    expect(shifts[0]).toMatchObject({ before: 5, during: 400, unit: 'ms', service: 'api' })
    expect(shifts[1]).toMatchObject({ before: 100, during: 150 })
    expect(shifts[0]?.series).toHaveLength(12)
  })
})
