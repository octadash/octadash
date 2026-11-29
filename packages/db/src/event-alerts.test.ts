import { describe, expect, it } from 'vitest'
import { filterSql } from './clickhouse/event-alerts'
import { checkEventAlert, crosses, type EventAlertInput, filtersOf } from './event-alerts'

const base: EventAlertInput = {
  projectId: null,
  name: 'Failed tool calls',
  event: 'tool_called',
  filters: [{ property: 'outcome', op: 'is', value: 'failed' }],
  measure: 'count',
  measureProperty: null,
  comparison: 'at_least',
  threshold: 1,
  windowMinutes: 60,
  level: 'emergency',
  enabled: true,
}

describe('event alerts', () => {
  it('keeps only well-formed filters, from JSON or a list', () => {
    expect(
      filtersOf(
        JSON.stringify([
          { property: 'outcome', op: 'is', value: 'failed' },
          { property: '', op: 'is', value: 'x' },
          { property: 'ms', op: 'gt', value: 500 },
          { property: 'plan', op: 'nope', value: 'pro' },
        ]),
      ),
    ).toEqual([
      { property: 'outcome', op: 'is', value: 'failed' },
      { property: 'ms', op: 'gt', value: '500' },
      { property: 'plan', op: 'is', value: 'pro' },
    ])
    expect(filtersOf('not json')).toEqual([])
  })

  it('says what is wrong before saving', () => {
    expect(checkEventAlert(base)).toBeNull()
    expect(checkEventAlert({ ...base, name: ' ' })).toBe('name')
    expect(checkEventAlert({ ...base, windowMinutes: 0 })).toBe('window')
    expect(checkEventAlert({ ...base, windowMinutes: 1441 })).toBe('window')
    // "Fewer than 0" can never happen.
    expect(checkEventAlert({ ...base, comparison: 'fewer_than', threshold: 0 })).toBe('threshold')
    expect(checkEventAlert({ ...base, measure: 'sum', measureProperty: null })).toBe('measure')
    expect(
      checkEventAlert({ ...base, filters: [{ property: 'ms', op: 'gt', value: 'slow' }] }),
    ).toBe('filter')
  })

  it('crosses at least and fewer than', () => {
    expect(crosses({ comparison: 'at_least', threshold: 1 }, 1)).toBe(true)
    expect(crosses({ comparison: 'at_least', threshold: 1 }, 0)).toBe(false)
    expect(crosses({ comparison: 'fewer_than', threshold: 5 }, 4)).toBe(true)
    expect(crosses({ comparison: 'fewer_than', threshold: 5 }, 5)).toBe(false)
  })

  it('turns filters into SQL with every value as a parameter', () => {
    const { sql, params } = filterSql([
      { property: 'outcome', op: 'is', value: "failed' OR 1=1" },
      { property: 'ms', op: 'gt', value: '500' },
      { property: 'error', op: 'missing', value: '' },
    ])
    expect(sql).not.toContain('failed')
    expect(sql).toContain('{v1:Float64}')
    expect(sql).toContain('NOT JSONHas(properties, {k2:String})')
    expect(params).toEqual({ k0: 'outcome', v0: "failed' OR 1=1", k1: 'ms', v1: 500, k2: 'error' })
  })
})
