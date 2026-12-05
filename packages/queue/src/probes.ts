import type { Redis } from 'ioredis'

const TARGETS = 'octadash:probe:targets'
const RESULTS = 'octadash:probe:results'
const CURSOR = 'octadash:probe:cursor'
/** About a day of results from three probes and a thousand monitors; the worker reads them in seconds. */
const RESULTS_MAX = 500_000

/** A batch of results from one probe, as it came. */
export interface ProbeBatch {
  /** The stream entry id, the worker's cursor. */
  id: string
  location: string
  /** JSON: an array of results. */
  results: string
}

/**
 * What probes in other places read and send, kept in Valkey so a probe never
 * touches Postgres: the worker writes the list of monitors to check, the
 * ingest serves it and queues what the probes send, and the worker reads it
 * back on its uptime tick.
 */
export class ValkeyProbes {
  constructor(private readonly redis: Redis) {}

  /** `targets` is JSON; written only when it changed. */
  async writeTargets(targets: string): Promise<void> {
    await this.redis.set(TARGETS, targets)
  }

  readTargets(): Promise<string | null> {
    return this.redis.get(TARGETS)
  }

  async push(location: string, results: string): Promise<void> {
    await this.redis.xadd(
      RESULTS,
      'MAXLEN',
      '~',
      String(RESULTS_MAX),
      '*',
      'location',
      location,
      'results',
      results,
    )
  }

  /** Batches after `cursor` (a stream id, or "0" for all), oldest first. */
  async read(cursor: string, count = 200): Promise<ProbeBatch[]> {
    const answer = (await this.redis.xread('COUNT', count, 'STREAMS', RESULTS, cursor)) as
      | [string, [string, string[]][]][]
      | null
    const entries = answer?.[0]?.[1] ?? []
    return entries.map(([id, fields]) => {
      const value = (name: string) => fields[fields.indexOf(name) + 1] ?? ''
      return { id, location: value('location'), results: value('results') }
    })
  }

  readCursor(): Promise<string | null> {
    return this.redis.get(CURSOR)
  }

  async saveCursor(cursor: string): Promise<void> {
    await this.redis.set(CURSOR, cursor)
  }
}
