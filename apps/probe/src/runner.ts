import type { Logger } from '@octadash/core'
import type {
  CheckOptions,
  CheckResult,
  PortCheckOptions,
  ProbeResult,
  ProbeTarget,
} from '@octadash/uptime'
import { MAX_PROBE_RESULTS } from '@octadash/uptime/probe'

/** After a failure the next check comes sooner, as on the install's own server. */
const RETRY_AFTER_FAILURE_MS = 20_000
/** Results kept while the install does not answer; the oldest go first. */
const MAX_BUFFERED = 20_000

export interface ProbeDeps {
  /** The monitors to check, or null when the list did not change since `version`. */
  fetchTargets(version: string | null): Promise<{ version: string; monitors: ProbeTarget[] } | null>
  send(results: ProbeResult[]): Promise<void>
  check(url: string, options: CheckOptions): Promise<CheckResult>
  checkPort(target: string, options: PortCheckOptions): Promise<CheckResult>
  /** Can this probe reach the internet? A probe that cannot says nothing about the monitors. */
  isOnline(): Promise<boolean>
  now(): number
  log: Logger
  allowPrivate?: boolean
  concurrency?: number
}

interface Slot {
  target: ProbeTarget
  nextAt: number
  running: boolean
}

/**
 * Checks the install's monitors from where it runs, on each monitor's own
 * interval, and sends what it saw back to the ingest in batches. It decides
 * nothing: the install compares the places and calls a monitor down only when
 * enough of them agree.
 */
export class ProbeRunner {
  private readonly slots = new Map<string, Slot>()
  private version: string | null = null
  private buffer: ProbeResult[] = []
  private running = 0
  private online: { value: boolean; at: number } | null = null
  private readonly inflight = new Set<Promise<void>>()

  constructor(private readonly deps: ProbeDeps) {}

  get size() {
    return this.slots.size
  }

  /** Reads the list again; new monitors start within their first interval. */
  async refresh(): Promise<void> {
    const found = await this.deps.fetchTargets(this.version)
    if (!found) return
    this.version = found.version
    const now = this.deps.now()
    const seen = new Set<string>()
    for (const target of found.monitors) {
      seen.add(target.id)
      const slot = this.slots.get(target.id)
      if (!slot) {
        this.slots.set(target.id, {
          target,
          nextAt:
            now + Math.floor(Math.random() * Math.min(target.interval_seconds * 1000, 10_000)),
          running: false,
        })
        continue
      }
      if (JSON.stringify(slot.target) !== JSON.stringify(target)) slot.nextAt = now
      slot.target = target
    }
    for (const id of this.slots.keys()) if (!seen.has(id)) this.slots.delete(id)
  }

  /** Starts the checks that are due. */
  tick(): void {
    const now = this.deps.now()
    const limit = this.deps.concurrency ?? 20
    for (const slot of this.slots.values()) {
      if (slot.running || slot.nextAt > now || this.running >= limit) continue
      const promise = this.run(slot)
      this.inflight.add(promise)
      void promise.finally(() => this.inflight.delete(promise))
    }
  }

  async drain(): Promise<void> {
    await Promise.all([...this.inflight])
  }

  /** Sends what was checked. A failed send keeps the results for the next try. */
  async flush(): Promise<void> {
    while (this.buffer.length > 0) {
      const batch = this.buffer.slice(0, MAX_PROBE_RESULTS)
      try {
        await this.deps.send(batch)
      } catch (err) {
        this.deps.log.warn({ err, results: this.buffer.length }, 'results not sent, will retry')
        return
      }
      this.buffer = this.buffer.slice(batch.length)
    }
  }

  private async run(slot: Slot) {
    const { target } = slot
    slot.running = true
    this.running++
    const started = this.deps.now()
    try {
      const timeoutMs = Math.min(
        (target.timeout_seconds ?? 10) * 1000,
        30_000,
        target.interval_seconds * 500,
      )
      const port = target.kind === 'tcp' || target.kind === 'udp'
      const result = port
        ? await this.deps.checkPort(target.url, {
            timeoutMs,
            payload: target.payload,
            keyword: target.keyword,
            allowPrivate: this.deps.allowPrivate,
          })
        : await this.deps.check(target.url, {
            kind: target.kind === 'health' ? 'health' : 'site',
            allowPrivate: this.deps.allowPrivate,
            timeoutMs,
            keyword: target.keyword
              ? { text: target.keyword, absent: target.keyword_absent }
              : null,
          })
      slot.nextAt =
        started +
        (result.up
          ? target.interval_seconds * 1000
          : Math.min(RETRY_AFTER_FAILURE_MS, target.interval_seconds * 1000))
      if (!result.up && !(await this.isOnline())) return
      this.buffer.push({
        monitor_id: target.id,
        at: started,
        up: result.up,
        status: result.status,
        duration_ms: result.durationMs,
        error: result.up ? null : (result.error ?? `HTTP ${result.status}`),
        ip: result.ip,
        detail: result.answer ? JSON.stringify(result.answer).slice(0, 4096) : null,
      })
      if (this.buffer.length > MAX_BUFFERED) this.buffer = this.buffer.slice(-MAX_BUFFERED)
    } catch (err) {
      this.deps.log.error({ err, monitor: target.id }, 'check crashed')
      slot.nextAt = started + target.interval_seconds * 1000
    } finally {
      slot.running = false
      this.running--
    }
  }

  /** Asked at most every 30 seconds, however many checks fail at once. */
  private async isOnline(): Promise<boolean> {
    const now = this.deps.now()
    if (this.online && now - this.online.at < 30_000) return this.online.value
    const value = await this.deps.isOnline().catch(() => false)
    if (!value) this.deps.log.warn('this probe cannot reach the internet; failures are not sent')
    this.online = { value, at: now }
    return value
  }
}
