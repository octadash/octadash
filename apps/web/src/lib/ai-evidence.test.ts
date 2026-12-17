import { describe, expect, it } from 'vitest'
import { pickRequests, summarizeChecks, trimData } from './ai-evidence'

describe('trimData', () => {
  it('cuts long text and lists, and leaves out names and the diagnosis', () => {
    const out = trimData({
      reason: 'x'.repeat(1000),
      issues: Array.from({ length: 20 }, (_, i) => ({ id: String(i) })),
      by: 'A person',
      checked: { host: 'example.com' },
      deep: { a: { b: { c: 1 } } },
      runbook: 'Restart the API.',
    }) as Record<string, unknown>
    expect((out.reason as string).length).toBe(400)
    expect(out.issues).toHaveLength(10)
    expect(out).not.toHaveProperty('by')
    expect(out).not.toHaveProperty('checked')
    // The runbook goes whole and current on its own, not cut inside the data.
    expect(out).not.toHaveProperty('runbook')
    expect(out.deep).toEqual({ a: { b: '…' } })
  })
})

describe('summarizeChecks', () => {
  it('counts failures by reason, the most first', () => {
    const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 12, m))
    const summary = summarizeChecks([
      { at: at(0), up: true, statusCode: 200, error: '' },
      { at: at(1), up: false, statusCode: 502, error: '' },
      { at: at(2), up: false, statusCode: null, error: 'timeout' },
      { at: at(3), up: false, statusCode: 502, error: '' },
    ])
    expect(summary).toMatchObject({
      checks: 4,
      failed: 3,
      firstFailure: at(1).toISOString(),
      reasons: [
        { reason: 'HTTP 502', count: 2 },
        { reason: 'timeout', count: 1 },
      ],
    })
    expect(summarizeChecks([])).toBeNull()
  })
})

describe('pickRequests', () => {
  it('puts failing requests first, then the slowest', () => {
    const r = (name: string, errors: number, p95Ms: number) => ({
      name,
      service: 'api',
      count: 10,
      errors,
      p95Ms,
    })
    expect(
      pickRequests([r('GET /a', 0, 900), r('POST /b', 3, 100), r('GET /c', 0, 2000.4)]).map((x) => [
        x.name,
        x.p95Ms,
      ]),
    ).toEqual([
      ['POST /b', 100],
      ['GET /c', 2000],
      ['GET /a', 900],
    ])
  })
})
