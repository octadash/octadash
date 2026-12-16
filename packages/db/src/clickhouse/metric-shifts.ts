import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

/**
 * Metrics that moved around a moment (an emergency's start): each gauge or
 * distribution a product sent, its average before and after, its peak after,
 * and a short series of averages over the whole window, the ones that moved
 * the most first. Counters are left out: their rate needs more than a few
 * points to read right, and errors and requests already have their own
 * evidence.
 */

export interface MetricShift {
  name: string
  service: string
  unit: string
  /** Average of the points before the moment. */
  before: number
  /** Average from the moment on. */
  during: number
  /** Highest bucket average from the moment on. */
  peak: number
  /** Bucket averages over the window, oldest first; null where nothing came. */
  series: (number | null)[]
}

export interface MetricShiftWindow {
  orgId: string
  projectId: string
  from: Date
  /** The moment: buckets from here on count as "during". */
  at: Date
  to: Date
}

/** Buckets the window is cut into. */
export const SHIFT_BUCKETS = 12

/** One bucket's average of one metric, as the query returns it. */
export interface ShiftPoint {
  name: string
  service: string
  unit: string
  bucket: number
  value: number
}

/** Three significant digits: enough to read a change, few tokens. */
const round = (value: number) => (value === 0 ? 0 : Number(value.toPrecision(3)))

/**
 * The shifts from bucket averages: metrics with points on both sides of
 * `atBucket`, ranked by how far the average moved relative to before (a
 * metric that went from nothing to something ranks by its size), at most
 * `limit`.
 */
export function rankShifts(
  points: ShiftPoint[],
  atBucket: number,
  buckets = SHIFT_BUCKETS,
  limit = 8,
): MetricShift[] {
  const byMetric = new Map<string, ShiftPoint[]>()
  for (const p of points) {
    const key = `${p.name}\u0000${p.service}`
    byMetric.set(key, [...(byMetric.get(key) ?? []), p])
  }
  const shifts: { shift: MetricShift; score: number }[] = []
  for (const list of byMetric.values()) {
    const first = list[0]
    if (!first) continue
    const before = list.filter((p) => p.bucket < atBucket).map((p) => p.value)
    const after = list.filter((p) => p.bucket >= atBucket).map((p) => p.value)
    if (before.length === 0 || after.length === 0) continue
    const avg = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
    const b = avg(before)
    const d = avg(after)
    const score = b === 0 ? (d === 0 ? 0 : Number.POSITIVE_INFINITY) : Math.abs(d - b) / Math.abs(b)
    if (score === 0) continue
    const series: (number | null)[] = Array.from({ length: buckets }, () => null)
    for (const p of list) if (p.bucket >= 0 && p.bucket < buckets) series[p.bucket] = round(p.value)
    shifts.push({
      score,
      shift: {
        name: first.name,
        service: first.service,
        unit: first.unit,
        before: round(b),
        during: round(d),
        peak: round(Math.max(...after)),
        series,
      },
    })
  }
  return shifts
    .sort((x, y) => y.score - x.score || x.shift.name.localeCompare(y.shift.name))
    .slice(0, limit)
    .map((s) => s.shift)
}

/** The bucket a moment falls in, and each bucket's length in seconds. */
export function shiftBuckets(window: Pick<MetricShiftWindow, 'from' | 'at' | 'to'>) {
  const seconds = Math.max(1, (window.to.getTime() - window.from.getTime()) / 1000)
  const step = Math.max(1, Math.ceil(seconds / SHIFT_BUCKETS))
  const atBucket = Math.floor((window.at.getTime() - window.from.getTime()) / 1000 / step)
  return { step, atBucket }
}

/** The metrics of one product that moved the most around `at`. */
export async function metricShifts(
  client: ClickHouseClient,
  window: MetricShiftWindow,
  limit = 8,
): Promise<MetricShift[]> {
  const { step, atBucket } = shiftBuckets(window)
  const result = await client.query({
    query: `
      SELECT name, service, any(unit) AS unit,
        toUInt32(intDiv(toUnixTimestamp(timestamp) - {fromSec:Int64}, {step:UInt32})) AS bucket,
        avg(v) AS value
      FROM (
        SELECT name, service, unit, timestamp,
          multiIf(type = 'gauge' OR (type = 'sum' AND is_monotonic = 0), value,
            count > 0 AND sum IS NOT NULL, sum / count, NULL) AS v
        FROM metrics
        WHERE org_id = {org:UUID} AND project_id = {project:UUID}
          AND timestamp >= {from:DateTime64(3, 'UTC')} AND timestamp < {to:DateTime64(3, 'UTC')}
          AND (type = 'gauge' OR (type = 'sum' AND is_monotonic = 0)
            OR type IN ('histogram', 'exponential_histogram', 'summary'))
      )
      WHERE v IS NOT NULL AND isFinite(v)
      GROUP BY name, service, bucket
      ORDER BY name, service, bucket
      LIMIT 6000`,
    query_params: {
      org: window.orgId,
      project: window.projectId,
      from: toClickHouseTime(window.from),
      to: toClickHouseTime(window.to),
      fromSec: Math.floor(window.from.getTime() / 1000),
      step,
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    name: string
    service: string
    unit: string
    bucket: number | string
    value: number | string
  }>()
  return rankShifts(
    rows.map((r) => ({
      name: r.name,
      service: r.service,
      unit: r.unit,
      bucket: Number(r.bucket),
      value: Number(r.value),
    })),
    atBucket,
    SHIFT_BUCKETS,
    limit,
  )
}
