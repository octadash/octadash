import { createLogger } from '@octadash/core'
import type { CheckResult, ProbeResult, ProbeTarget } from '@octadash/uptime'
import { describe, expect, it } from 'vitest'
import { ProbeRunner } from './runner'

const T0 = Date.parse('2026-12-05T12:00:00Z')

function target(overrides: Partial<ProbeTarget> = {}): ProbeTarget {
  return {
    id: 'm1',
    kind: 'site',
    url: 'https://example.com',
    interval_seconds: 60,
    timeout_seconds: 10,
    keyword: null,
    keyword_absent: false,
    payload: null,
    ...overrides,
  }
}

function answer(up: boolean): CheckResult {
  return {
    url: 'https://example.com',
    up,
    status: up ? 200 : 503,
    durationMs: 90,
    stages: { dnsMs: 4, connectMs: 20, tlsMs: 30, firstByteMs: 60 },
    error: up ? null : 'HTTP 503',
    ip: '203.0.113.7',
    finalUrl: null,
    redirects: [],
    httpsRedirect: null,
    tls: null,
    answer: up ? null : { headers: { server: 'x' }, body: 'down' },
  }
}

function setup(targets: ProbeTarget[], answers: boolean[] = [], online = true) {
  let now = T0
  const sent: ProbeResult[][] = []
  const asked: (string | null)[] = []
  let failSend = false
  let list = { version: 'v1', monitors: targets }
  const runner = new ProbeRunner({
    fetchTargets: async (version) => {
      asked.push(version)
      return version === list.version ? null : list
    },
    send: async (results) => {
      if (failSend) throw new Error('down')
      sent.push(results)
    },
    check: async () => answer(answers.shift() ?? true),
    checkPort: async () => answer(answers.shift() ?? true),
    isOnline: async () => online,
    now: () => now,
    log: createLogger('test', 'silent'),
  })
  const advance = async (ms: number) => {
    const end = now + ms
    while (now < end) {
      now = Math.min(end, now + 1_000)
      runner.tick()
      await runner.drain()
    }
  }
  return {
    runner,
    sent,
    asked,
    advance,
    setList: (next: typeof list) => (list = next),
    failSend: (value: boolean) => (failSend = value),
  }
}

describe('ProbeRunner', () => {
  it('checks each monitor on its interval and sends the results', async () => {
    const t = setup([target()])
    await t.runner.refresh()
    await t.advance(130_000)
    await t.runner.flush()
    const results = t.sent.flat()
    expect(results).toHaveLength(3)
    expect(results[0]).toMatchObject({ monitor_id: 'm1', up: true, status: 200, error: null })
  })

  it('checks sooner after a failure and sends what the server answered', async () => {
    const t = setup([target()], [false, false])
    await t.runner.refresh()
    await t.advance(52_000)
    await t.runner.flush()
    const results = t.sent.flat()
    expect(results.map((r) => r.up)).toEqual([false, false, true])
    expect(results[0]?.error).toBe('HTTP 503')
    expect(JSON.parse(results[0]?.detail ?? '{}').body).toBe('down')
  })

  it('sends no failure while it cannot reach the internet', async () => {
    const t = setup([target()], [false, false, false], false)
    await t.runner.refresh()
    await t.advance(52_000)
    await t.runner.flush()
    expect(t.sent.flat()).toEqual([])
  })

  it('keeps results when the ingest does not answer, and sends them later', async () => {
    const t = setup([target()])
    await t.runner.refresh()
    await t.advance(11_000)
    t.failSend(true)
    await t.runner.flush()
    expect(t.sent).toEqual([])
    t.failSend(false)
    await t.runner.flush()
    expect(t.sent.flat()).toHaveLength(1)
  })

  it('asks for the list with its version and follows changes', async () => {
    const t = setup([target()])
    await t.runner.refresh()
    await t.runner.refresh()
    expect(t.asked).toEqual([null, 'v1'])
    expect(t.runner.size).toBe(1)
    t.setList({
      version: 'v2',
      monitors: [target({ id: 'm2', kind: 'tcp', url: 'tcp://example.com:22' })],
    })
    await t.runner.refresh()
    expect(t.runner.size).toBe(1)
    await t.advance(11_000)
    await t.runner.flush()
    expect(t.sent.flat()[0]?.monitor_id).toBe('m2')
  })
})
