import type { Redis } from 'ioredis'

const KEY = 'octadash:services:heard'
/** The same kind of store for product events, one entry per product (service `events`). */
export const EVENTS_HEARD_KEY = 'octadash:events:heard'

/** One service of one product: the `service.name` its logs, traces and metrics carry. */
export interface ServiceRef {
  orgId: string
  projectId: string
  service: string
}

export interface HeardService extends ServiceRef {
  /** When its data last reached the worker (arrival, not the time inside the data). */
  at: Date
}

/**
 * When each service last sent anything (a log line, a span, a metric point),
 * written by the worker as batches arrive and read by the "service went
 * quiet" check. Arrival time, so an exporter that sends late still counts as
 * alive, and one minute of data costs one write per service, not per row.
 */
export interface ServicesHeardStore {
  mark(services: ServiceRef[], at: Date): Promise<void>
  list(): Promise<HeardService[]>
  /** Forgets services not heard since then: renamed or removed for good. */
  forget(before: Date): Promise<void>
}

const field = (s: ServiceRef) => `${s.orgId}|${s.projectId}|${s.service}`

function parse(key: string, value: string): HeardService | null {
  const first = key.indexOf('|')
  const second = key.indexOf('|', first + 1)
  const ms = Number(value)
  if (first < 0 || second < 0 || !Number.isFinite(ms)) return null
  return {
    orgId: key.slice(0, first),
    projectId: key.slice(first + 1, second),
    service: key.slice(second + 1),
    at: new Date(ms),
  }
}

/** The distinct services of a batch; rows with no service name are left out. */
export function servicesOf(
  rows: readonly { org_id: string; project_id: string; service: string }[],
): ServiceRef[] {
  const seen = new Map<string, ServiceRef>()
  for (const row of rows) {
    if (!row.service) continue
    const ref = { orgId: row.org_id, projectId: row.project_id, service: row.service }
    seen.set(field(ref), ref)
  }
  return [...seen.values()]
}

export class ValkeyServicesHeard implements ServicesHeardStore {
  constructor(
    private readonly redis: Redis,
    private readonly key = KEY,
  ) {}

  async mark(services: ServiceRef[], at: Date) {
    if (services.length === 0) return
    await this.redis.hset(
      this.key,
      Object.fromEntries(services.map((s) => [field(s), String(at.getTime())])),
    )
  }

  async list() {
    const all = await this.redis.hgetall(this.key)
    return Object.entries(all)
      .map(([key, value]) => parse(key, value))
      .filter((s): s is HeardService => s !== null)
  }

  async forget(before: Date) {
    const old = (await this.list()).filter((s) => s.at < before)
    if (old.length > 0) await this.redis.hdel(this.key, ...old.map(field))
  }
}

export class MemoryServicesHeard implements ServicesHeardStore {
  heard = new Map<string, number>()

  async mark(services: ServiceRef[], at: Date) {
    for (const s of services) this.heard.set(field(s), at.getTime())
  }

  async list() {
    return [...this.heard.entries()]
      .map(([key, ms]) => parse(key, String(ms)))
      .filter((s): s is HeardService => s !== null)
  }

  async forget(before: Date) {
    for (const [key, ms] of this.heard) if (ms < before.getTime()) this.heard.delete(key)
  }
}
