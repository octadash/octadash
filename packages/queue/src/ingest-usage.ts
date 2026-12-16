import type { Redis } from 'ioredis'

/** A UTC month: "2026-12". */
export const usageMonth = (at: Date) => at.toISOString().slice(0, 7)

const DEFAULT_RATE = 'octadash:ingest-rate-default'
const key = (orgId: string, month: string) => `octadash:ingest-usage:${orgId}:${month}`
/** Kept a little over a year, for the history of the last months. */
const KEEP_SECONDS = 400 * 86_400

/** Why the ingest answered 429 instead of taking items. */
export type Refusal = 'rate_limited' | 'over_quota'
/** Items taken but left out by the source's rules, counted. */
export type LeftOut = 'dropped' | 'sampled'
const FIELDS = ['items', 'rate_limited', 'over_quota', 'dropped', 'sampled', 'invalid'] as const
type Field = (typeof FIELDS)[number]

/**
 * One organization's month at the ingest: items taken, and items refused by
 * reason, overall and per source (`bySource[id]`).
 */
export interface IngestUsage {
  month: string
  items: number
  refused: Record<Refusal, number>
  leftOut: Record<LeftOut, number>
  /** Requests refused as invalid (400 or 413) whose key was read: not items, requests. */
  invalid: number
  bySource: Record<string, { items: number; invalid: number } & Record<Refusal | LeftOut, number>>
}

/**
 * What the ingest took and refused per organization and month, in one Valkey
 * hash each: `items`, `rate_limited`, `over_quota` and the same per source
 * (`items:<source>`). The ingest adds in memory and writes every few
 * seconds, so a busy source costs one Valkey call per flush, not per request.
 */
export class ValkeyIngestUsage {
  private pending = new Map<string, Map<string, number>>()

  constructor(private readonly redis: Redis) {}

  /** Counts items for a later flush. `sourceId` may be null for a key from before sources. */
  add(orgId: string, sourceId: string | null, field: Field, n: number, at = new Date()) {
    if (n <= 0) return
    const hash = key(orgId, usageMonth(at))
    let fields = this.pending.get(hash)
    if (!fields) {
      fields = new Map()
      this.pending.set(hash, fields)
    }
    fields.set(field, (fields.get(field) ?? 0) + n)
    if (sourceId) fields.set(`${field}:${sourceId}`, (fields.get(`${field}:${sourceId}`) ?? 0) + n)
  }

  /** Writes what was counted since the last flush. Counts stay pending if Valkey fails. */
  async flush(): Promise<void> {
    if (this.pending.size === 0) return
    const batch = this.pending
    this.pending = new Map()
    const pipeline = this.redis.multi()
    for (const [hash, fields] of batch) {
      for (const [field, n] of fields) pipeline.hincrby(hash, field, n)
      pipeline.expire(hash, KEEP_SECONDS)
    }
    try {
      await pipeline.exec()
    } catch (err) {
      for (const [hash, fields] of batch) {
        for (const [field, n] of fields) {
          let into = this.pending.get(hash)
          if (!into) {
            into = new Map()
            this.pending.set(hash, into)
          }
          into.set(field, (into.get(field) ?? 0) + n)
        }
      }
      throw err
    }
  }

  /** The ingest's default rate per source, so the panel can show it. */
  async writeDefaultRate(rate: number): Promise<void> {
    await this.redis.set(DEFAULT_RATE, String(rate))
  }

  /** Null when no ingest has said yet. */
  async readDefaultRate(): Promise<number | null> {
    const value = await this.redis.get(DEFAULT_RATE)
    return value === null ? null : Number(value)
  }

  /** Items taken this month, flushed or not: what the quota compares with. */
  async itemsThisMonth(orgId: string, at = new Date()): Promise<number> {
    const hash = key(orgId, usageMonth(at))
    const stored = Number((await this.redis.hget(hash, 'items')) ?? 0)
    return stored + (this.pending.get(hash)?.get('items') ?? 0)
  }

  /** One month of one organization, as stored. */
  async read(orgId: string, month: string): Promise<IngestUsage> {
    const raw = await this.redis.hgetall(key(orgId, month))
    const usage: IngestUsage = {
      month,
      items: 0,
      refused: { rate_limited: 0, over_quota: 0 },
      leftOut: { dropped: 0, sampled: 0 },
      invalid: 0,
      bySource: {},
    }
    for (const [field, value] of Object.entries(raw)) {
      const n = Number(value) || 0
      const [name, source] = field.split(':') as [Field, string | undefined]
      if (!FIELDS.includes(name)) continue
      if (source) {
        const counts = usage.bySource[source] ?? {
          items: 0,
          rate_limited: 0,
          over_quota: 0,
          dropped: 0,
          sampled: 0,
          invalid: 0,
        }
        counts[name] += n
        usage.bySource[source] = counts
      } else if (name === 'items') {
        usage.items += n
      } else if (name === 'invalid') {
        usage.invalid += n
      } else if (name === 'dropped' || name === 'sampled') {
        usage.leftOut[name] += n
      } else {
        usage.refused[name] += n
      }
    }
    return usage
  }
}
