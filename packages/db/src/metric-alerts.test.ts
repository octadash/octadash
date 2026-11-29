import { describe, expect, it } from 'vitest'
import { metricFilterSql } from './clickhouse/metric-queries'
import { checkMetricAlert, type MetricAlertInput, metricCrosses, metricStep } from './metric-alerts'

const base: MetricAlertInput = {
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

describe('metric alerts', () => {
  it('checks what the form sent', () => {
    expect(checkMetricAlert(base)).toBeNull()
    expect(checkMetricAlert({ ...base, name: ' ' })).toBe('name')
    expect(checkMetricAlert({ ...base, metric: '' })).toBe('metric')
    expect(checkMetricAlert({ ...base, agg: 'p99' as never })).toBe('agg')
    expect(checkMetricAlert({ ...base, threshold: Number.NaN })).toBe('threshold')
    // A level can be below zero (a temperature, a balance).
    expect(checkMetricAlert({ ...base, threshold: -5 })).toBeNull()
    expect(checkMetricAlert({ ...base, windowMinutes: 1441 })).toBe('window')
    expect(checkMetricAlert({ ...base, groupBy: ' host' })).toBe('group')
    expect(
      checkMetricAlert({ ...base, filters: [{ property: 'cpu', op: 'gt', value: 'high' }] }),
    ).toBe('filter')
  })

  it('crosses strictly', () => {
    expect(metricCrosses(base, 1000)).toBe(false)
    expect(metricCrosses(base, 1000.5)).toBe(true)
    expect(metricCrosses({ comparison: 'below', threshold: 1 }, 0)).toBe(true)
    expect(metricCrosses({ comparison: 'below', threshold: 1 }, 1)).toBe(false)
  })

  it('picks a round step of at most 150 points', () => {
    const at = new Date('2026-11-29T12:00:00Z')
    const back = (hours: number) => new Date(at.getTime() - hours * 3_600_000)
    expect(metricStep(back(1), at)).toBe(60)
    expect(metricStep(back(24), at)).toBe(900)
    expect(metricStep(back(24 * 7), at)).toBe(10_800)
    expect(metricStep(back(24 * 30), at)).toBe(21_600)
  })

  it('puts every filter value in a parameter', () => {
    const { sql, params } = metricFilterSql([
      { property: 'queue', op: 'is', value: "x' OR 1=1" },
      { property: 'service', op: 'contains', value: 'api' },
      { property: 'resource.host.name', op: 'exists', value: '' },
      { property: 'size', op: 'gt', value: '10' },
    ])
    expect(sql).not.toContain('OR 1=1')
    expect(sql).toContain('attributes[{mk0:String}] = {mv0:String}')
    expect(sql).toContain('positionCaseInsensitive(service, {mv1:String})')
    expect(sql).toContain('mapContains(resource, {mk2:String})')
    expect(params).toMatchObject({ mk0: 'queue', mv0: "x' OR 1=1", mk2: 'host.name', mv3: 10 })
  })
})
