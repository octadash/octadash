import { describe, expect, it } from 'vitest'
import { formatDuration, parseTracesState, tracesHref, waterfall } from './traces'

describe('traces state', () => {
  it('reads the address and writes it back without defaults', () => {
    const state = parseTracesState({ service: 'api', name: 'GET /a', min: '250', errors: '1' })
    expect(state).toEqual({
      service: 'api',
      name: 'GET /a',
      min: 250,
      errors: true,
      order: 'slowest',
      health: false,
    })
    expect(tracesHref('/p/x/logs/traces', { id: '24h' }, state, { order: 'newest' })).toBe(
      '/p/x/logs/traces?service=api&name=GET+%2Fa&min=250&errors=1&order=newest',
    )
    expect(tracesHref('/p/x/logs/traces', { id: '7d' }, parseTracesState({}))).toBe(
      '/p/x/logs/traces?period=7d',
    )
  })
})

describe('formatDuration', () => {
  it('picks the unit', () => {
    expect(formatDuration(0.25, 'en')).toBe('0.25 ms')
    expect(formatDuration(4.56, 'en')).toBe('4.6 ms')
    expect(formatDuration(820.4, 'en')).toBe('820 ms')
    expect(formatDuration(1400, 'en')).toBe('1.4 s')
    expect(formatDuration(125_000, 'en')).toBe('2 min 5 s')
  })
})

describe('waterfall', () => {
  it('puts children under their parent by start, and orphans at the top', () => {
    const rows = waterfall([
      { spanId: 'a', parentSpanId: '', offsetMs: 0 },
      { spanId: 'c', parentSpanId: 'a', offsetMs: 20 },
      { spanId: 'b', parentSpanId: 'a', offsetMs: 10 },
      { spanId: 'd', parentSpanId: 'b', offsetMs: 11 },
      { spanId: 'e', parentSpanId: 'missing', offsetMs: 5 },
      { spanId: 'x', parentSpanId: 'y', offsetMs: 1 },
      { spanId: 'y', parentSpanId: 'x', offsetMs: 2 },
    ])
    expect(rows.map((r) => `${r.span.spanId}${r.depth}`)).toEqual([
      'a0',
      'b1',
      'd2',
      'c1',
      'e0',
      'x0',
      'y1',
    ])
  })
})
