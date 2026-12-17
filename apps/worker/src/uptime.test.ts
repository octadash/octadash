import { createLogger } from '@octadash/core'
import type { ActiveMonitor, MonitorStatus, UptimeCheckRow } from '@octadash/db'
import type { CheckResult } from '@octadash/uptime'
import { describe, expect, it } from 'vitest'
import { type DnsEvent, runTime, type SlowEvent, type Transition, UptimeScheduler } from './uptime'

const T0 = Date.parse('2026-11-28T12:00:00Z')

function monitor(overrides: Partial<ActiveMonitor> = {}): ActiveMonitor {
  return {
    id: 'm1',
    org_id: 'o1',
    project_id: 'p1',
    name: 'Site',
    kind: 'site',
    url: 'https://example.com',
    interval_seconds: 60,
    grace_seconds: 0,
    heartbeat_token: null,
    schedule: null,
    timeout_seconds: 10,
    payload: null,
    keyword: null,
    keyword_absent: false,
    slow_ms: null,
    dns_answer: null,
    status_parts: [],
    time_zone: 'UTC',
    status: 'unknown',
    status_since: null,
    updated_at: new Date(T0 - 3_600_000),
    ...overrides,
  }
}

function result(up: boolean, overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    url: 'https://example.com',
    up,
    status: up ? 200 : 503,
    durationMs: 120,
    stages: { dnsMs: 4, connectMs: 20, tlsMs: 30, firstByteMs: 60 },
    error: up ? null : 'HTTP 503',
    ip: '203.0.113.7',
    finalUrl: 'https://example.com/',
    redirects: [],
    httpsRedirect: null,
    tls: null,
    answer: null,
    ...overrides,
  }
}

function setup(
  monitors: ActiveMonitor[],
  answers: boolean[] = [],
  online = { value: true },
  locations: { id: string; name: string }[] = [],
) {
  let now = T0
  const rows: UptimeCheckRow[] = []
  const transitions: Transition[] = []
  const statuses = new Map<string, MonitorStatus>(monitors.map((m) => [m.id, m.status]))
  const pings = new Map<string, number>()
  const failures = new Map<string, number>()
  const starts = new Map<string, number>()
  const checks: { url: string; deep?: boolean; keyword?: unknown }[] = []
  const ports: { target: string; payload?: string | null; keyword?: string | null }[] = []
  const stream: { id: string; location: string; results: string }[] = []
  const targets: string[] = []
  const durations: number[] = []
  const slow: SlowEvent[] = []
  const dnsAnswers: (string[] | null)[] = []
  const dnsEvents: DnsEvent[] = []
  const dnsChecks: { target: string; expected?: string | null }[] = []
  let cursor: string | null = '0'
  const scheduler = new UptimeScheduler({
    loadLocations: async () => locations,
    probes: {
      writeTargets: async (json) => {
        targets.push(json)
      },
      read: async (after) => stream.filter((b) => Number(b.id) > Number(after.split('-')[0])),
      readCursor: async () => cursor,
      saveCursor: async (value) => {
        cursor = value
      },
    },
    loadMonitors: async () => monitors,
    checkPort: async (target, options) => {
      ports.push({ target, payload: options.payload, keyword: options.keyword })
      return result(answers.shift() ?? true, { status: null, error: 'no reply' })
    },
    check: async (url, options) => {
      checks.push({ url, deep: options.deep, keyword: options.keyword })
      return result(answers.shift() ?? true, {
        durationMs: durations.shift() ?? 120,
        ...(options.deep
          ? { tls: { validTo: '', daysLeft: 20, issuer: null, trusted: true } }
          : {}),
      })
    },
    readPings: async (ids) =>
      new Map(ids.flatMap((id) => (pings.has(id) ? [[id, pings.get(id) as number] as const] : []))),
    readFailures: async (ids) =>
      new Map(
        ids.flatMap((id) => (failures.has(id) ? [[id, failures.get(id) as number] as const] : [])),
      ),
    readStarts: async (ids) =>
      new Map(
        ids.flatMap((id) => (starts.has(id) ? [[id, starts.get(id) as number] as const] : [])),
      ),
    writeRows: async (batch) => {
      rows.push(...batch)
    },
    setStatus: async (id, from, to) => {
      if (statuses.get(id) !== from) return false
      statuses.set(id, to)
      return true
    },
    onTransition: async (t) => {
      transitions.push(t)
    },
    onSlow: async (event) => {
      slow.push(event)
    },
    checkDns: async (target, options) => {
      dnsChecks.push({ target, expected: options.expected })
      const records = dnsAnswers.shift() ?? ['203.0.113.7']
      return {
        ...result(records !== null, { status: null, error: records ? null : 'ENOTFOUND' }),
        records: records ?? [],
      }
    },
    onDnsAnswer: async (event) => {
      dnsEvents.push(event)
    },
    isOnline: async () => online.value,
    now: () => now,
    log: createLogger('test', 'silent'),
  })
  /** Advances the clock second by second, ticking like the real loop. */
  const advance = async (ms: number) => {
    const end = now + ms
    while (now < end) {
      now = Math.min(end, now + 1_000)
      await scheduler.tick()
      await scheduler.drain()
    }
    await scheduler.flush()
  }
  return {
    scheduler,
    rows,
    durations,
    slow,
    dnsAnswers,
    dnsEvents,
    dnsChecks,
    transitions,
    statuses,
    pings,
    failures,
    starts,
    checks,
    ports,
    advance,
    setNow: (t: number) => (now = t),
    targets,
    /** A probe in `location` sends one check of m1. */
    probe: async (location: string, up: boolean) => {
      stream.push({
        id: String(stream.length + 1),
        location,
        results: JSON.stringify([
          {
            monitor_id: 'm1',
            at: now,
            up,
            status: up ? 200 : 503,
            duration_ms: 80,
            error: up ? null : 'HTTP 503',
            ip: '203.0.113.7',
          },
        ]),
      })
      await scheduler.readProbes()
    },
  }
}

describe('UptimeScheduler', () => {
  it('checks on time, writes results and reads the certificate on the first check', async () => {
    const t = setup([monitor()])
    await t.scheduler.reload()
    await t.advance(130_000)
    expect(t.rows.length).toBe(3)
    expect(t.checks[0]?.deep).toBe(true)
    expect(t.checks.slice(1).every((c) => !c.deep)).toBe(true)
    expect(t.rows[0]).toMatchObject({
      monitor_id: 'm1',
      up: 1,
      status_code: 200,
      cert_days: 20,
      dns_ms: 4,
      connect_ms: 20,
      tls_ms: 30,
      first_byte_ms: 60,
    })
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['unknown>up'])
  })

  it('goes down after 3 failures in a row, checking sooner after each failure, and recovers', async () => {
    const t = setup([monitor({ status: 'up' })], [false, false, false, true])
    await t.scheduler.reload()
    await t.advance(11_000) // first check (spread over the first 10 s)
    expect(t.transitions).toEqual([])
    await t.advance(41_000) // two retries 20 s apart
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down'])
    expect(t.transitions[0]).toMatchObject({ reason: 'HTTP 503', ip: '203.0.113.7' })
    await t.advance(21_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down', 'down>up'])
    expect(t.statuses.get('m1')).toBe('up')
  })

  it('calls nothing down while this server is offline', async () => {
    const online = { value: false }
    const t = setup(
      [monitor({ status: 'up' }), monitor({ id: 'm2', status: 'up' })],
      Array(20).fill(false),
      online,
    )
    await t.scheduler.reload()
    await t.advance(120_000)
    expect(t.transitions).toEqual([])
    online.value = true
    await t.advance(60_000)
    expect(t.transitions.map((x) => `${x.monitor.id} ${x.to}`).sort()).toEqual([
      'm1 down',
      'm2 down',
    ])
  })

  it('counts answers over the slow line in a row, and ends the run at a fast or failed one', async () => {
    const t = setup([monitor({ status: 'up', slow_ms: 1000 })], [true, true, true, false])
    t.durations.push(1500, 2200, 400)
    await t.scheduler.reload()
    await t.advance(11_000)
    await t.advance(120_000)
    expect(
      t.slow.map((e) => (e.slow ? `slow ${e.ms} x${e.inARow}` : `back failed=${e.failed}`)),
    ).toEqual(['slow 1500 x1', 'slow 2200 x2', 'back failed=false'])
    // A failure after a fast answer says nothing: no run was going on.
    expect(t.slow).toHaveLength(3)
  })

  it('tells a DNS answer change only once the same new answer came twice', async () => {
    const t = setup([
      monitor({
        kind: 'dns',
        url: 'dns://pagebird.com/A',
        keyword: '203.0.113',
        status: 'up',
        dns_answer: ['203.0.113.7'],
      }),
    ])
    t.dnsAnswers.push(
      ['203.0.113.7'],
      ['198.51.100.2'], // once: maybe a stale cache
      ['203.0.113.7'],
      ['198.51.100.2'],
      null, // a failure forgets the candidate
      ['198.51.100.2'],
      ['198.51.100.2'],
      ['198.51.100.2'],
    )
    await t.scheduler.reload()
    await t.advance(11_000)
    await t.advance(60_000 * 7)
    expect(t.dnsChecks[0]).toEqual({ target: 'dns://pagebird.com/A', expected: '203.0.113' })
    expect(t.dnsEvents.map((e) => `${e.before?.join()}>${e.after.join()}`)).toEqual([
      '203.0.113.7>198.51.100.2',
    ])
    expect(t.checks).toEqual([])
    expect(t.rows[0]).toMatchObject({ dns_ms: 4 })
  })

  it('keeps the first DNS answer without telling a change', async () => {
    const t = setup([monitor({ kind: 'dns', url: 'dns://pagebird.com/MX', status: 'up' })])
    t.dnsAnswers.push(['10 mx.pagebird.com'], ['10 mx.pagebird.com'])
    await t.scheduler.reload()
    await t.advance(80_000)
    expect(t.dnsEvents.map((e) => [e.before, e.after])).toEqual([[null, ['10 mx.pagebird.com']]])
  })

  it('without a slow line, says nothing about speed', async () => {
    const t = setup([monitor({ status: 'up' })])
    t.durations.push(9000, 9000)
    await t.scheduler.reload()
    await t.advance(130_000)
    expect(t.slow).toEqual([])
  })

  it('does not go down on one or two failures', async () => {
    const t = setup([monitor({ status: 'up' })], [false, false, true, false, false, true])
    await t.scheduler.reload()
    await t.advance(300_000)
    expect(t.transitions).toEqual([])
  })

  it('calls a heartbeat down after its interval plus grace without a ping, and up when it pings', async () => {
    const beat = monitor({
      id: 'hb',
      kind: 'heartbeat',
      url: null,
      heartbeat_token: 'x',
      interval_seconds: 300,
      grace_seconds: 60,
      status: 'up',
      updated_at: new Date(T0 - 3_600_000),
    })
    const t = setup([beat])
    t.pings.set('hb', T0 - 200_000)
    await t.scheduler.reload()
    await t.advance(30_000)
    expect(t.transitions).toEqual([])
    expect(t.rows.filter((r) => r.up === 1)).toHaveLength(1)
    await t.advance(150_000) // 380 s since the ping > 360 s allowed
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down'])
    expect(t.transitions[0]?.reason).toBe('no ping for 6 min')
    await t.advance(60_000)
    expect(t.transitions).toHaveLength(1)
    t.pings.set('hb', T0 + 240_000)
    await t.advance(20_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down', 'down>up'])
  })

  it('gives a new heartbeat its interval before calling it down', async () => {
    const beat = monitor({
      id: 'hb',
      kind: 'heartbeat',
      url: null,
      interval_seconds: 600,
      updated_at: new Date(T0),
    })
    const t = setup([beat])
    await t.scheduler.reload()
    await t.advance(590_000)
    expect(t.transitions).toEqual([])
    await t.advance(30_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to} ${x.reason}`)).toEqual([
      'unknown>down no ping yet',
    ])
  })

  it('calls a heartbeat down at once when its job reports failure, and up on the next good call', async () => {
    const beat = monitor({
      id: 'hb',
      kind: 'heartbeat',
      url: null,
      interval_seconds: 86_400,
      grace_seconds: 1800,
      status: 'up',
    })
    const t = setup([beat])
    t.pings.set('hb', T0 - 60_000)
    await t.scheduler.reload()
    await t.advance(20_000)
    t.failures.set('hb', T0 + 20_000)
    await t.advance(20_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to} ${x.reason}`)).toEqual([
      'up>down job reported failure',
    ])
    expect(t.rows.filter((r) => r.error === 'job reported failure')).toHaveLength(1)
    t.pings.set('hb', T0 + 60_000)
    await t.advance(20_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down', 'down>up'])
  })

  it('times a run from its /start to the ping that ends it', async () => {
    const beat = monitor({
      id: 'hb',
      kind: 'heartbeat',
      url: null,
      heartbeat_token: 'x',
      interval_seconds: 3600,
      status: 'up',
    })
    const t = setup([beat])
    t.pings.set('hb', T0 - 600_000)
    await t.scheduler.reload()
    await t.advance(5_000)
    expect(t.rows.at(-1)?.run_ms).toBeUndefined()
    t.starts.set('hb', T0 + 10_000)
    t.pings.set('hb', T0 + 52_000)
    await t.advance(60_000)
    expect(t.rows.at(-1)?.run_ms).toBe(42_000)
    // A ping with no new /start is not timed.
    t.pings.set('hb', T0 + 66_000)
    await t.advance(30_000)
    expect(t.rows).toHaveLength(3)
    expect(t.rows.at(-1)?.run_ms).toBeUndefined()
  })

  it('reads run times only from a start that belongs to the run', () => {
    expect(runTime(null, 100, 0)).toBeNull()
    expect(runTime(50, 100, 0)).toBe(50)
    expect(runTime(50, 100, 60)).toBeNull()
    expect(runTime(150, 100, 0)).toBeNull()
    expect(runTime(0, 3 * 86_400_000, -1)).toBeNull()
  })

  it('reads a heartbeat cron schedule in the organization time zone', async () => {
    // Every day at 9:00 AM São Paulo = 12:00 UTC; the call came at 9:05 yesterday.
    const beat = monitor({
      id: 'hb',
      kind: 'heartbeat',
      url: null,
      interval_seconds: 86_400,
      grace_seconds: 600,
      schedule: '0 9 * * *',
      time_zone: 'America/Sao_Paulo',
      status: 'up',
      updated_at: new Date(T0 - 3 * 86_400_000),
    })
    const t = setup([beat])
    t.pings.set('hb', T0 - 86_400_000 + 300_000)
    await t.scheduler.reload()
    await t.advance(590_000)
    expect(t.transitions).toEqual([])
    await t.advance(30_000)
    expect(t.transitions.map((x) => `${x.from}>${x.to}`)).toEqual(['up>down'])
  })

  it('drops deleted monitors and rechecks edited ones at once', async () => {
    const monitors = [monitor(), monitor({ id: 'm2' })]
    const t = setup(monitors)
    await t.scheduler.reload()
    await t.advance(15_000)
    expect(t.scheduler.size).toBe(2)
    const before = t.checks.length
    monitors.splice(1, 1)
    monitors[0] = monitor({ updated_at: new Date(T0 + 15_000), url: 'https://new.example.com' })
    await t.scheduler.reload()
    expect(t.scheduler.size).toBe(1)
    await t.advance(1_000)
    expect(t.checks.length).toBe(before + 1)
  })

  it('keeps results when ClickHouse refuses them', async () => {
    const t = setup([monitor()])
    let fail = true
    const written: number[] = []
    // biome-ignore lint/suspicious/noExplicitAny: swapping a private dependency in a test
    ;(t.scheduler as any).deps.writeRows = async (batch: UptimeCheckRow[]) => {
      if (fail) throw new Error('down')
      written.push(batch.length)
    }
    await t.scheduler.reload()
    await t.advance(130_000)
    fail = false
    await t.scheduler.flush()
    expect(written).toEqual([3])
  })

  it('checks TCP and UDP monitors as ports, and pages for their keyword', async () => {
    const t = setup(
      [
        monitor({
          id: 'sip',
          kind: 'udp',
          url: 'udp://voice.example.com:5080',
          payload: 'OPTIONS sip:voice.example.com:5080 SIP/2.0\n\n',
          keyword: 'SIP/2.0',
        }),
        monitor({ id: 'page', keyword: 'Maintenance', keyword_absent: true }),
      ],
      [false, false, false, false, false, false],
    )
    await t.scheduler.reload()
    await t.advance(120_000)
    expect(t.ports[0]).toEqual({
      target: 'udp://voice.example.com:5080',
      payload: 'OPTIONS sip:voice.example.com:5080 SIP/2.0\n\n',
      keyword: 'SIP/2.0',
    })
    expect(t.checks[0]).toMatchObject({
      url: 'https://example.com',
      keyword: { text: 'Maintenance', absent: true },
    })
    const sip = t.transitions.find((x) => x.monitor.id === 'sip')
    expect(sip).toMatchObject({ to: 'down', reason: 'no reply' })
    expect(t.rows.find((r) => r.monitor_id === 'sip')).toMatchObject({
      up: 0,
      status_code: null,
      error: 'no reply',
    })
  })

  describe('checked from other places', () => {
    const places = [
      { id: 'fra', name: 'Frankfurt' },
      { id: 'sao', name: 'São Paulo' },
    ]

    it('gives probes every monitor but heartbeats, and writes the list only when it changes', async () => {
      const t = setup(
        [monitor(), monitor({ id: 'm2', kind: 'heartbeat', url: null })],
        [],
        { value: true },
        places,
      )
      await t.scheduler.reload()
      await t.scheduler.reload()
      expect(t.targets).toHaveLength(1)
      const list = JSON.parse(t.targets[0] ?? '{}')
      expect(list.monitors.map((m: { id: string }) => m.id)).toEqual(['m1'])
      expect(list.version).toMatch(/^[0-9a-f]{16}$/)
    })

    it('writes no list without probes', async () => {
      const t = setup([monitor()])
      await t.scheduler.reload()
      expect(t.targets).toEqual([])
    })

    it('does not call it down when only this server fails and another place sees it up', async () => {
      const t = setup([monitor({ status: 'up' })], [false, false, false, false], { value: true }, [
        places[0] as { id: string; name: string },
      ])
      await t.scheduler.reload()
      await t.probe('fra', true)
      await t.advance(52_000)
      expect(t.rows.filter((r) => r.location === undefined && r.up === 0)).toHaveLength(3)
      expect(t.transitions).toEqual([])
      expect(t.rows.find((r) => r.location === 'fra')).toMatchObject({ up: 1, monitor_id: 'm1' })
    })

    it('calls it down when two places agree, and names them', async () => {
      const t = setup([monitor({ status: 'up' })], [false, false, false, false], { value: true }, [
        places[0] as { id: string; name: string },
      ])
      await t.scheduler.reload()
      await t.probe('fra', true)
      await t.advance(52_000)
      expect(t.transitions).toEqual([])
      await t.probe('fra', false)
      await t.probe('fra', false)
      expect(t.transitions).toEqual([])
      await t.probe('fra', false)
      expect(t.transitions).toHaveLength(1)
      expect(t.transitions[0]).toMatchObject({
        to: 'down',
        reason: 'HTTP 503',
        places: { down: ['', 'Frankfurt'], checked: 2 },
      })
      // Frankfurt sees it back: they no longer agree, so it is up.
      await t.probe('fra', true)
      expect(t.transitions.map((x) => x.to)).toEqual(['down', 'up'])
    })

    it('takes two of three places, whichever they are', async () => {
      const t = setup([monitor({ status: 'up' })], [], { value: true }, places)
      await t.scheduler.reload()
      await t.advance(11_000)
      for (let i = 0; i < 3; i++) {
        await t.probe('fra', false)
        await t.probe('sao', false)
      }
      expect(t.transitions[0]).toMatchObject({
        to: 'down',
        places: { down: ['Frankfurt', 'São Paulo'], checked: 3 },
      })
    })

    it('stops counting a place that stopped sending', async () => {
      const t = setup([monitor({ status: 'up' })], Array(30).fill(false), { value: true }, [
        places[0] as { id: string; name: string },
      ])
      await t.scheduler.reload()
      await t.probe('fra', true)
      await t.advance(300_000)
      expect(t.transitions.map((x) => x.to)).toEqual(['down'])
      expect(t.transitions[0]?.places).toBeUndefined()
    })

    it('skips results from a place deleted since, and for monitors no longer checked', async () => {
      const t = setup([monitor({ status: 'up' })], [], { value: true }, [])
      await t.scheduler.reload()
      await t.probe('fra', false)
      await t.scheduler.flush()
      expect(t.rows).toEqual([])
    })
  })
})
