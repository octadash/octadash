import { createHash } from 'node:crypto'
import type { Logger } from '@octadash/core'
import type { ActiveMonitor, MonitorStatus, UptimeCheckRow } from '@octadash/db'
import { toClickHouseTime } from '@octadash/db'
import {
  type CheckOptions,
  type CheckResult,
  type DnsCheckOptions,
  judgeHeartbeat,
  type PingCheckOptions,
  type PortCheckOptions,
  type ProbeResult,
  type ProbeTarget,
  placesNeeded,
  sameRecords,
} from '@octadash/uptime'

/** Failed checks in a row before a site or health monitor is down. */
export const FAILURES_TO_DOWN = 3
/** After a failure the next check comes sooner, to confirm or clear it. */
const RETRY_AFTER_FAILURE_MS = 20_000
/** The certificate and the http to https redirect are read about once an hour. */
const DEEP_EVERY_MS = 3_600_000
/** Heartbeat pings are compared this often. */
const HEARTBEAT_EVERY_MS = 10_000
const MAX_BUFFERED_ROWS = 100_000
/** Probe results read from Valkey per call. */
const PROBE_BATCHES = 200
/** On a first start, probe results this old are still read. */
const PROBE_LOOKBACK_MS = 120_000

export interface Transition {
  monitor: ActiveMonitor
  from: MonitorStatus
  to: MonitorStatus
  at: Date
  /** What the last check saw: "HTTP 503", "timeout", "no ping for 65 min". */
  reason: string | null
  /** The address the host resolved to on the last check; null for heartbeats. */
  ip?: string | null
  /** The status code of the last check, when the server answered. */
  status?: number | null
  /**
   * Checked from more than one place: the places that saw it down (an empty
   * name is this server) and how many places checked it.
   */
  places?: { down: string[]; checked: number }
}

/** Probe results in Valkey and the list of monitors they check (see @octadash/queue). */
export interface ProbeStore {
  writeTargets(targets: string): Promise<void>
  read(cursor: string, count?: number): Promise<{ id: string; location: string; results: string }[]>
  readCursor(): Promise<string | null>
  saveCursor(cursor: string): Promise<void>
}

export interface UptimeDeps {
  loadMonitors(): Promise<ActiveMonitor[]>
  check(url: string, options: CheckOptions): Promise<CheckResult>
  /** TCP and UDP monitors. */
  checkPort(target: string, options: PortCheckOptions): Promise<CheckResult>
  readPings(monitorIds: string[]): Promise<Map<string, number>>
  /** When each heartbeat's job last called /fail. */
  readFailures?(monitorIds: string[]): Promise<Map<string, number>>
  /** When each heartbeat's job last called /start: a ping after it gives the run time. */
  readStarts?(monitorIds: string[]): Promise<Map<string, number>>
  /** What each job sent with its last ping (`failed` false) or failure (true). */
  readOutputs?(
    monitorIds: string[],
    failed: boolean,
  ): Promise<Map<string, { at: number; output: string }>>
  writeRows(rows: UptimeCheckRow[]): Promise<void>
  /** Saves a state change; false when the monitor changed meanwhile. */
  setStatus(monitorId: string, from: MonitorStatus, to: MonitorStatus, at: Date): Promise<boolean>
  onTransition(transition: Transition): Promise<void>
  /**
   * A site or /health check against its slow line: each check over it (with
   * how many in a row), and the first one back under it, or that failed.
   */
  onSlow?(event: SlowEvent): Promise<void>
  /** Ping monitors. */
  checkPing?(target: string, options: PingCheckOptions): Promise<CheckResult>
  /** DNS monitors. */
  checkDns?(target: string, options: DnsCheckOptions): Promise<CheckResult & { records: string[] }>
  /**
   * A DNS monitor's answer, seen twice in a row, differs from the one kept:
   * `before` is null the first time (nothing to compare with yet).
   */
  onDnsAnswer?(event: DnsEvent): Promise<void>
  /**
   * Can this server reach the internet? Asked before calling anything down, so
   * a network failure on Octadash's side does not read as every product down.
   */
  isOnline(): Promise<boolean>
  now(): number
  log: Logger
  allowPrivate?: boolean
  concurrency?: number
  /** Probes that check the same monitors from other places. */
  probes?: ProbeStore
  /** The other places, by id; reloaded with the monitors. */
  loadLocations?(): Promise<{ id: string; name: string }[]>
}

export type SlowEvent =
  | { monitor: ActiveMonitor; at: Date; slow: true; ms: number; inARow: number }
  /** Back under the line, or `failed` (down is its own emergency, so this ends quietly). */
  | { monitor: ActiveMonitor; at: Date; slow: false; failed: boolean }

export interface DnsEvent {
  monitor: ActiveMonitor
  at: Date
  before: string[] | null
  after: string[]
}

/** What one other place last saw of a monitor. */
interface PlaceState {
  /** Failed checks in a row. */
  failures: number
  at: number
  error: string | null
  status: number | null
  ip: string | null
}

interface Slot {
  monitor: ActiveMonitor
  status: MonitorStatus
  nextAt: number
  failures: number
  running: boolean
  lastDeepAt: number
  lastPing: number | null
  lastFail: number | null
  /** When this server last checked it; 0 before the first check. */
  checkedAt: number
  /** This server's last failed check, for the reason of a down. */
  lastError: { error: string; status: number | null; ip: string | null } | null
  /** The other places, by location id. */
  places: Map<string, PlaceState>
  /**
   * Checks in a row over the monitor's slow line; -1 until the first check,
   * so a "slow" left open by a restart still ends at the first fast answer.
   */
  slowRun: number
  /** DNS monitors: the answer kept, and a different one seen once, waiting for a second look. */
  dnsAnswer: string[] | null
  dnsCandidate: string[] | null
}

/**
 * Runs every monitor on time from memory, so a check every minute costs no
 * Postgres query: the list is reloaded every 30 seconds, results go to
 * ClickHouse in batches, and only state changes touch Postgres and alerts.
 *
 * One worker runs the checks. Running several would check twice; splitting
 * monitors between workers comes with the hosted version.
 *
 * Probes in other places check the same monitors and send their results
 * through the ingest. A monitor checked from several places is down only when
 * enough of them agree (`placesNeeded`): two of two or of three, a majority
 * from four up, so a network problem in one place wakes no one. A place that
 * stopped sending stops counting.
 */
export class UptimeScheduler {
  private readonly slots = new Map<string, Slot>()
  private rows: UptimeCheckRow[] = []
  private running = 0
  private lastHeartbeatAt = 0
  private online: { value: boolean; at: number } | null = null
  private readonly inflight = new Set<Promise<void>>()
  /** The other places' names, by id. */
  private locations = new Map<string, string>()
  private targetsVersion: string | null = null
  private cursor: string | null = null

  constructor(private readonly deps: UptimeDeps) {}

  /** Syncs the in-memory list with Postgres. New monitors start within their first interval. */
  async reload(): Promise<void> {
    const [monitors, locations] = await Promise.all([
      this.deps.loadMonitors(),
      this.deps.loadLocations?.() ?? [],
    ])
    this.locations = new Map(locations.map((l) => [l.id, l.name]))
    const now = this.deps.now()
    const seen = new Set<string>()
    for (const monitor of monitors) {
      seen.add(monitor.id)
      const slot = this.slots.get(monitor.id)
      if (!slot) {
        this.slots.set(monitor.id, {
          monitor,
          status: monitor.status,
          // Spread the first checks over a few seconds instead of firing all at once.
          nextAt:
            now + Math.floor(Math.random() * Math.min(monitor.interval_seconds * 1000, 10_000)),
          failures: 0,
          running: false,
          lastDeepAt: 0,
          lastPing: null,
          lastFail: null,
          checkedAt: 0,
          lastError: null,
          places: new Map(),
          slowRun: -1,
          dnsAnswer: monitor.dns_answer,
          dnsCandidate: null,
        })
        continue
      }
      const edited = slot.monitor.updated_at.getTime() !== monitor.updated_at.getTime()
      if (edited) {
        // A new URL or interval is checked at once; the failure count starts over.
        slot.nextAt = now
        slot.failures = 0
        slot.lastDeepAt = 0
        slot.status = monitor.status
        slot.places.clear()
        slot.dnsAnswer = monitor.dns_answer
        slot.dnsCandidate = null
      }
      slot.monitor = monitor
    }
    for (const id of this.slots.keys()) if (!seen.has(id)) this.slots.delete(id)
    await this.publishTargets(monitors)
  }

  /**
   * The monitors a probe checks: every one but heartbeats, which are called,
   * not checked. Written to Valkey only when there are probes and the list changed.
   */
  private async publishTargets(monitors: ActiveMonitor[]) {
    if (!this.deps.probes || this.locations.size === 0) return
    const targets: ProbeTarget[] = monitors
      // DNS and ping monitors are checked from here only: a probe of an older
      // version would read them as pages and call them down from its place.
      // A provider's status page says the same from everywhere: only this server reads it.
      .filter(
        (m) =>
          m.kind !== 'heartbeat' &&
          m.kind !== 'dns' &&
          m.kind !== 'ping' &&
          m.kind !== 'status' &&
          m.url,
      )
      .map((m) => ({
        id: m.id,
        kind: m.kind as ProbeTarget['kind'],
        url: m.url ?? '',
        interval_seconds: m.interval_seconds,
        timeout_seconds: m.timeout_seconds,
        keyword: m.keyword,
        keyword_absent: m.keyword_absent,
        payload: m.payload,
      }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const json = JSON.stringify(targets)
    const version = createHash('sha256').update(json).digest('hex').slice(0, 16)
    if (version === this.targetsVersion) return
    await this.deps.probes.writeTargets(`{"version":"${version}","monitors":${json}}`)
    this.targetsVersion = version
  }

  /**
   * Reads what the probes sent since the last call: each result is a row with
   * its place, and may change the monitor's state when the places now agree.
   */
  async readProbes(): Promise<void> {
    const probes = this.deps.probes
    if (!probes) return
    this.cursor ??= (await probes.readCursor()) ?? `${this.deps.now() - PROBE_LOOKBACK_MS}-0`
    const touched = new Set<Slot>()
    let skipped = 0
    for (let round = 0; round < 10; round++) {
      const batches = await probes.read(this.cursor, PROBE_BATCHES)
      if (batches.length === 0) break
      for (const batch of batches) {
        this.cursor = batch.id
        // A place deleted since it sent this.
        if (!this.locations.has(batch.location)) continue
        let results: ProbeResult[]
        try {
          results = JSON.parse(batch.results) as ProbeResult[]
        } catch {
          continue
        }
        for (const result of results) {
          const slot = this.slots.get(result.monitor_id)
          if (!slot || slot.monitor.kind === 'heartbeat') {
            skipped++
            continue
          }
          this.recordPlace(slot, batch.location, result)
          touched.add(slot)
        }
      }
      if (batches.length < PROBE_BATCHES) break
    }
    await probes.saveCursor(this.cursor)
    if (skipped > 0)
      this.deps.log.info({ skipped }, 'probe results for monitors no longer checked skipped')
    for (const slot of touched) await this.judge(slot, new Date(this.deps.now()))
  }

  private recordPlace(slot: Slot, location: string, result: ProbeResult) {
    const { monitor } = slot
    const previous = slot.places.get(location)
    slot.places.set(location, {
      failures: result.up ? 0 : (previous?.failures ?? 0) + 1,
      at: result.at,
      error: result.up ? null : (result.error ?? `HTTP ${result.status}`),
      status: result.status,
      ip: result.ip,
    })
    this.rows.push({
      org_id: monitor.org_id,
      project_id: monitor.project_id,
      monitor_id: monitor.id,
      timestamp: toClickHouseTime(new Date(result.at)),
      up: result.up ? 1 : 0,
      status_code: result.status,
      duration_ms: result.duration_ms,
      error: result.error ?? (result.up ? '' : `HTTP ${result.status}`),
      cert_days: null,
      ip: result.ip ?? '',
      detail: result.detail ?? '',
      location,
    })
  }

  /**
   * Which places checked the monitor lately and which of them see it down.
   * This server counts unless it cannot reach the internet; another place
   * counts while its results keep coming.
   */
  private verdict(slot: Slot, now: number, withHome: boolean) {
    const fresh = slot.monitor.interval_seconds * 3000 + 60_000
    const active: { name: string; down: boolean; error: string | null }[] = []
    if (withHome && slot.checkedAt > 0)
      active.push({
        name: '',
        down: slot.failures >= FAILURES_TO_DOWN,
        error: slot.lastError?.error ?? null,
      })
    for (const [id, place] of slot.places) {
      const name = this.locations.get(id)
      if (name === undefined || now - place.at > fresh) continue
      active.push({ name, down: place.failures >= FAILURES_TO_DOWN, error: place.error })
    }
    const down = active.filter((p) => p.down)
    return {
      down: active.length > 0 && down.length >= placesNeeded(active.length),
      places: active.length > 1 ? { down: down.map((p) => p.name), checked: active.length } : null,
      reason: down[0]?.error ?? null,
      homeDown: withHome && slot.failures >= FAILURES_TO_DOWN,
    }
  }

  /** Some place's last check answered: this server's, or a probe's still counting. */
  private seenUp(slot: Slot, now: number) {
    if (slot.checkedAt > 0 && slot.failures === 0) return true
    const fresh = slot.monitor.interval_seconds * 3000 + 60_000
    for (const [id, place] of slot.places)
      if (this.locations.has(id) && now - place.at <= fresh && place.failures === 0) return true
    return false
  }

  /** Moves the monitor to down or up when the places' verdict says so. */
  private async judge(slot: Slot, at: Date) {
    const now = this.deps.now()
    let verdict = this.verdict(slot, now, true)
    if (verdict.down && slot.status !== 'down') {
      // A failure seen here counts only while this server reaches the internet.
      if (verdict.homeDown && !(await this.isOnline())) verdict = this.verdict(slot, now, false)
      if (!verdict.down) return
      const home = slot.lastError
      await this.transition(
        slot,
        'down',
        at,
        verdict.reason ?? 'down',
        verdict.homeDown && home ? { ip: home.ip, status: home.status } : undefined,
        verdict.places ?? undefined,
      )
    } else if (!verdict.down && slot.status !== 'up' && this.seenUp(slot, now)) {
      await this.transition(slot, 'up', at, null)
    }
  }

  /** Over the slow line counts; the first answer under it, or a failure, ends the run. */
  private async judgeSpeed(slot: Slot, result: CheckResult, at: Date) {
    const line = slot.monitor.slow_ms
    if (!this.deps.onSlow || !line) {
      slot.slowRun = 0
      return
    }
    const ms = result.durationMs
    if (result.up && ms !== null && ms >= line) {
      slot.slowRun = Math.max(slot.slowRun, 0) + 1
      await this.deps.onSlow({ monitor: slot.monitor, at, slow: true, ms, inARow: slot.slowRun })
    } else if (slot.slowRun !== 0) {
      slot.slowRun = 0
      await this.deps.onSlow({ monitor: slot.monitor, at, slow: false, failed: !result.up })
    }
  }

  /**
   * A DNS answer counts as changed once the same new answer came twice in a
   * row, so a resolver that answers from a stale cache once does not alert.
   * A failed check forgets the candidate (down is its own emergency).
   */
  private async judgeDns(slot: Slot, records: string[] | null, at: Date) {
    if (!records || sameRecords(records, slot.dnsAnswer)) {
      slot.dnsCandidate = null
      return
    }
    if (slot.dnsAnswer !== null && !sameRecords(records, slot.dnsCandidate)) {
      slot.dnsCandidate = records
      return
    }
    const before = slot.dnsAnswer
    slot.dnsAnswer = records
    slot.dnsCandidate = null
    await this.deps.onDnsAnswer?.({ monitor: slot.monitor, at, before, after: records })
  }

  /** Starts the checks that are due. Heartbeats are compared with their last ping. */
  async tick(): Promise<void> {
    const now = this.deps.now()
    const limit = this.deps.concurrency ?? 20
    const heartbeats: Slot[] = []
    for (const slot of this.slots.values()) {
      if (slot.monitor.kind === 'heartbeat') {
        heartbeats.push(slot)
        continue
      }
      if (slot.running || slot.nextAt > now || this.running >= limit) continue
      this.track(this.runCheck(slot))
    }
    if (heartbeats.length > 0 && now - this.lastHeartbeatAt >= HEARTBEAT_EVERY_MS) {
      this.lastHeartbeatAt = now
      await this.checkHeartbeats(heartbeats)
    }
  }

  /** Writes the buffered results. A failed write keeps them for the next try. */
  async flush(): Promise<void> {
    if (this.rows.length === 0) return
    const batch = this.rows
    this.rows = []
    try {
      await this.deps.writeRows(batch)
    } catch (err) {
      this.deps.log.warn({ err, rows: batch.length }, 'uptime results not written, will retry')
      // Capped, so a long ClickHouse outage cannot exhaust memory; the oldest go first.
      this.rows = [...batch, ...this.rows].slice(-MAX_BUFFERED_ROWS)
    }
  }

  /** Waits for the checks in progress. */
  async drain(): Promise<void> {
    await Promise.all([...this.inflight])
  }

  get size() {
    return this.slots.size
  }

  private track(promise: Promise<void>) {
    this.inflight.add(promise)
    void promise.finally(() => this.inflight.delete(promise))
  }

  private async runCheck(slot: Slot) {
    const { monitor } = slot
    slot.running = true
    this.running++
    const started = this.deps.now()
    const deep = started - slot.lastDeepAt >= DEEP_EVERY_MS
    try {
      const timeoutMs = Math.min(
        (monitor.timeout_seconds ?? 10) * 1000,
        30_000,
        monitor.interval_seconds * 500,
      )
      const port = monitor.kind === 'tcp' || monitor.kind === 'udp'
      const dns = monitor.kind === 'dns' ? this.deps.checkDns : undefined
      const ping = monitor.kind === 'ping' ? this.deps.checkPing : undefined
      const result: CheckResult & { records?: string[] } = dns
        ? await dns(monitor.url ?? '', { timeoutMs, expected: monitor.keyword })
        : ping
          ? await ping(monitor.url ?? '', { timeoutMs, allowPrivate: this.deps.allowPrivate })
          : port
            ? await this.deps.checkPort(monitor.url ?? '', {
                timeoutMs,
                payload: monitor.payload,
                keyword: monitor.keyword,
                allowPrivate: this.deps.allowPrivate,
              })
            : await this.deps.check(monitor.url ?? '', {
                kind:
                  monitor.kind === 'health' || monitor.kind === 'status' ? monitor.kind : 'site',
                deep,
                allowPrivate: this.deps.allowPrivate,
                timeoutMs,
                keyword: monitor.keyword
                  ? { text: monitor.keyword, absent: monitor.keyword_absent }
                  : null,
                statusParts: monitor.kind === 'status' ? monitor.status_parts : [],
              })
      if (deep) slot.lastDeepAt = started
      const at = new Date(this.deps.now())
      this.rows.push({
        org_id: monitor.org_id,
        project_id: monitor.project_id,
        monitor_id: monitor.id,
        timestamp: toClickHouseTime(at),
        up: result.up ? 1 : 0,
        status_code: result.status,
        duration_ms: result.durationMs,
        error: result.error ?? (result.up ? '' : `HTTP ${result.status}`),
        cert_days: result.tls?.daysLeft ?? null,
        ip: result.ip ?? '',
        final_url: result.finalUrl ?? '',
        redirects: result.redirects,
        https_redirect: result.httpsRedirect === null ? null : result.httpsRedirect ? 1 : 0,
        tls_issuer: result.tls?.issuer ?? '',
        tls_trusted: result.tls ? (result.tls.trusted ? 1 : 0) : null,
        detail: result.answer ? JSON.stringify(result.answer) : '',
        dns_ms: result.stages.dnsMs,
        connect_ms: result.stages.connectMs,
        tls_ms: result.stages.tlsMs,
        first_byte_ms: result.stages.firstByteMs,
      })
      slot.checkedAt = started
      if (result.up) {
        slot.failures = 0
        slot.lastError = null
        slot.nextAt = started + monitor.interval_seconds * 1000
      } else {
        slot.failures++
        slot.lastError = {
          error: result.error ?? `HTTP ${result.status}`,
          status: result.status,
          ip: result.ip,
        }
        slot.nextAt = started + Math.min(RETRY_AFTER_FAILURE_MS, monitor.interval_seconds * 1000)
      }
      await this.judge(slot, at)
      await this.judgeSpeed(slot, result, at)
      if (result.records) await this.judgeDns(slot, result.up ? result.records : null, at)
    } catch (err) {
      this.deps.log.error({ err, monitor: monitor.id }, 'uptime check crashed')
      slot.nextAt = started + monitor.interval_seconds * 1000
    } finally {
      slot.running = false
      this.running--
    }
  }

  private async checkHeartbeats(slots: Slot[]) {
    const ids = slots.map((slot) => slot.monitor.id)
    let pings: Map<string, number>
    let failures: Map<string, number>
    let outputs: Map<string, { at: number; output: string }>
    let failOutputs: Map<string, { at: number; output: string }>
    let starts: Map<string, number>
    try {
      ;[pings, failures, outputs, failOutputs, starts] = await Promise.all([
        this.deps.readPings(ids),
        this.deps.readFailures?.(ids) ?? new Map<string, number>(),
        this.deps.readOutputs?.(ids, false) ?? new Map(),
        this.deps.readOutputs?.(ids, true) ?? new Map(),
        this.deps.readStarts?.(ids) ?? new Map<string, number>(),
      ])
    } catch (err) {
      // Without Valkey nothing can be said about heartbeats; do not call them down.
      this.deps.log.warn({ err }, 'heartbeat pings not readable')
      return
    }
    const now = this.deps.now()
    for (const slot of slots) {
      const { monitor } = slot
      const ping = pings.get(monitor.id) ?? null
      const fail = failures.get(monitor.id) ?? null
      const start = starts.get(monitor.id) ?? null
      if (ping !== null && ping !== slot.lastPing) {
        const runMs = runTime(start, ping, Math.max(slot.lastPing ?? 0, fail ?? 0))
        slot.lastPing = ping
        const output = outputs.get(monitor.id)
        this.rows.push(
          this.heartbeatRow(
            monitor,
            new Date(ping),
            true,
            '',
            output?.at === ping ? output.output : '',
            runMs,
          ),
        )
      }
      if (fail !== null && fail !== slot.lastFail) {
        const before = slot.lastFail ?? 0
        slot.lastFail = fail
        if (fail > (ping ?? 0)) {
          const output = failOutputs.get(monitor.id)
          this.rows.push(
            this.heartbeatRow(
              monitor,
              new Date(fail),
              false,
              'job reported failure',
              output?.at === fail ? output.output : '',
              runTime(start, fail, Math.max(before, ping ?? 0)),
            ),
          )
        }
      }
      const judged = judgeHeartbeat(
        {
          intervalSeconds: monitor.interval_seconds,
          schedule: monitor.schedule ?? null,
          graceSeconds: monitor.grace_seconds,
          timeZone: monitor.time_zone ?? 'UTC',
        },
        {
          lastCall: ping === null ? null : new Date(ping),
          lastFail: fail === null ? null : new Date(fail),
          // Until the first ping, the clock starts when the monitor was created or edited.
          since: monitor.updated_at,
        },
        new Date(now),
      )
      if (judged.state === 'up' && ping !== null) {
        await this.transition(slot, 'up', new Date(ping), null)
      } else if (judged.state === 'failed') {
        await this.transition(slot, 'down', judged.at, 'job reported failure')
      } else if (judged.state === 'late' && slot.status !== 'down') {
        const minutes = Math.round((now - (ping ?? monitor.updated_at.getTime())) / 60_000)
        const reason = ping === null ? 'no ping yet' : `no ping for ${minutes} min`
        this.rows.push(this.heartbeatRow(monitor, new Date(now), false, reason))
        await this.transition(slot, 'down', new Date(now), reason)
      }
    }
  }

  /** Asks at most every 30 seconds, however many monitors fail at once. */
  private async isOnline(): Promise<boolean> {
    const now = this.deps.now()
    if (this.online && now - this.online.at < 30_000) return this.online.value
    const value = await this.deps.isOnline().catch(() => false)
    if (!value)
      this.deps.log.warn('this server cannot reach the internet; no monitor is called down')
    this.online = { value, at: now }
    return value
  }

  private heartbeatRow(
    monitor: ActiveMonitor,
    at: Date,
    up: boolean,
    error: string,
    detail = '',
    runMs: number | null = null,
  ): UptimeCheckRow {
    return {
      org_id: monitor.org_id,
      project_id: monitor.project_id,
      monitor_id: monitor.id,
      timestamp: toClickHouseTime(at),
      up: up ? 1 : 0,
      status_code: null,
      duration_ms: null,
      error,
      cert_days: null,
      detail,
      ...(runMs === null ? {} : { run_ms: runMs }),
    }
  }

  private async transition(
    slot: Slot,
    to: MonitorStatus,
    at: Date,
    reason: string | null,
    check: { ip: string | null; status: number | null } = { ip: null, status: null },
    places?: { down: string[]; checked: number },
  ) {
    const from = slot.status
    if (from === to) return
    slot.status = to
    let saved = false
    try {
      saved = await this.deps.setStatus(slot.monitor.id, from, to, at)
    } catch (err) {
      // Postgres is down: try again on the next check.
      slot.status = from
      this.deps.log.warn({ err, monitor: slot.monitor.id }, 'monitor status not saved')
      return
    }
    if (!saved) return
    this.deps.log.info({ monitor: slot.monitor.id, from, to, reason }, 'monitor state changed')
    try {
      await this.deps.onTransition({
        monitor: slot.monitor,
        from,
        to,
        at,
        reason,
        ...check,
        ...(places ? { places } : {}),
      })
    } catch (err) {
      this.deps.log.error({ err, monitor: slot.monitor.id }, 'monitor transition not handled')
    }
  }
}

/** A run longer than this is not timed: its `/start` belonged to an older run. */
const LONGEST_RUN_MS = 2 * 86_400_000

/**
 * How long the run that ended at `end` took: from its `/start`, when that
 * start came after the previous ping or failure (`previous`), so a ping never
 * borrows the start of an earlier run.
 */
export function runTime(start: number | null, end: number, previous: number): number | null {
  if (start === null || start > end || start <= previous) return null
  const ms = end - start
  return ms <= LONGEST_RUN_MS ? ms : null
}

/** Runs the scheduler: reload every 30 s, tick every second, probes every 2 s, flush every 5 s. */
export function startUptime(scheduler: UptimeScheduler, log: Logger) {
  const safely = (name: string, fn: () => Promise<void>) => () => {
    fn().catch((err) => log.error({ err }, `uptime ${name} failed`))
  }
  const timers = [
    setInterval(
      safely('reload', () => scheduler.reload()),
      30_000,
    ),
    setInterval(
      safely('tick', () => scheduler.tick()),
      1_000,
    ),
    setInterval(
      safely('flush', () => scheduler.flush()),
      5_000,
    ),
    setInterval(
      safely('probes', () => scheduler.readProbes()),
      2_000,
    ),
  ]
  safely('reload', () => scheduler.reload())()
  return {
    async stop() {
      for (const timer of timers) clearInterval(timer)
      await scheduler.drain()
      await scheduler.flush()
    },
  }
}
