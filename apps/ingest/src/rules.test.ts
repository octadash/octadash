import { cleanRules, patternId } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { applyRules, traceShare } from './rules'

const log = (level: string, severity: number, trace = '', body = 'x') => ({
  level,
  severity_number: severity,
  trace_id: trace,
  service: 'api',
  body,
})

describe('applyRules', () => {
  it('keeps everything with no rules', () => {
    const rows = [log('debug', 5)]
    expect(applyRules(undefined, 'logs', rows)).toEqual({ kept: rows, dropped: 0, sampled: 0 })
  })

  it('drops by field, ignoring case, and counts them', () => {
    const rules = cleanRules({
      drop: [
        { kind: 'logs', field: 'body', op: 'contains', value: 'HEALTH' },
        { kind: 'events', field: 'event', op: 'equals', value: 'noise' },
      ],
    })
    const out = applyRules(rules, 'logs', [log('info', 9, '', 'GET /health 200'), log('info', 9)])
    expect(out.kept).toHaveLength(1)
    expect(out.dropped).toBe(1)
    const events = applyRules(rules, 'events', [{ event: 'Noise' }, { event: 'signed_up' }])
    expect(events.kept).toEqual([{ event: 'signed_up' }])
  })

  it('samples logs below warn and always keeps warn and above', () => {
    const rules = cleanRules({ logSample: 0 })
    const out = applyRules(rules, 'logs', [log('info', 9), log('warn', 13), log('error', 17)])
    expect(out.kept.map((r) => r.level)).toEqual(['warn', 'error'])
    expect(out.sampled).toBe(1)
  })

  it('keeps or leaves a whole trace together, and spans with an error', () => {
    const rules = cleanRules({ spanSample: 0.5 })
    const low = `${'0'.repeat(24)}10000000` // share 0.0625
    const high = `${'0'.repeat(24)}f0000000` // share 0.9375
    const spans = [
      { name: 'a', trace_id: low, status_code: 'ok' },
      { name: 'b', trace_id: low, status_code: 'ok' },
      { name: 'c', trace_id: high, status_code: 'ok' },
      { name: 'd', trace_id: high, status_code: 'error' },
    ]
    const out = applyRules(rules, 'spans', spans)
    expect(out.kept.map((s) => s.name)).toEqual(['a', 'b', 'd'])
    expect(out.sampled).toBe(1)
  })

  it('reads a share from the end of a trace id', () => {
    expect(traceShare(`${'a'.repeat(24)}80000000`)).toBe(0.5)
    expect(traceShare('')).toBeNull()
    expect(traceShare('0'.repeat(32))).toBeNull()
  })
})

describe('cleanRules', () => {
  it('keeps only valid shares and rules', () => {
    expect(
      cleanRules({
        logSample: 0.25,
        spanSample: 1,
        drop: [
          { kind: 'logs', field: 'level', op: 'equals', value: ' debug ' },
          { kind: 'logs', field: 'path', op: 'equals', value: 'x' },
          { kind: 'events', field: 'event', op: 'matches', value: 'x' },
          { kind: 'spans', field: 'name', op: 'contains', value: '' },
        ],
      }),
    ).toEqual({
      logSample: 0.25,
      drop: [{ kind: 'logs', field: 'level', op: 'equals', value: 'debug' }],
    })
    expect(cleanRules('nonsense')).toEqual({})
  })
})

describe('drop rules on a pattern', () => {
  it('leaves out every line of the pattern, whatever its numbers', () => {
    const rows = [
      { body: 'GET /health 200 in 3ms', severity_number: 9 },
      { body: 'GET /health 200 in 41ms', severity_number: 9 },
      { body: 'payment 1234 failed', severity_number: 17 },
    ]
    const id = patternId('GET /health 200 in 3ms')
    expect(id).toMatch(/^[0-9a-f]{12}$/)
    const out = applyRules(
      { drop: [{ kind: 'logs', field: 'pattern', op: 'equals', value: id }] },
      'logs',
      rows,
    )
    expect(out.kept).toEqual([rows[2]])
    expect(out.dropped).toBe(2)
  })
})

describe('cleanRules mask', () => {
  it('keeps valid mask rules once', () => {
    expect(
      cleanRules({
        mask: [
          { kind: 'attribute', value: ' cpf_cliente ' },
          { kind: 'attribute', value: 'cpf_cliente' },
          { kind: 'prefix', value: 'ab' },
          { kind: 'prefix', value: 'acme_live_' },
          { kind: 'prefix', value: 'has space' },
          { kind: 'regex', value: '.*' },
        ],
      }),
    ).toEqual({
      mask: [
        { kind: 'attribute', value: 'cpf_cliente' },
        { kind: 'prefix', value: 'acme_live_' },
      ],
    })
  })
})
