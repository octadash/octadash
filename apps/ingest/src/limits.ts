import type { IngestScope } from './keys'

/**
 * Ingest limits, so one runaway app cannot drown the rest and an organization
 * stays inside the quota it chose:
 *
 * - A rate per source, in items a second on average (a token bucket that
 *   holds ten seconds, so bursts pass): the source's own `rate_limit`, or the
 *   install's default. Kept in memory per ingest instance: no round trip per
 *   request, and with several instances each one holds its own share.
 * - A monthly quota of items per organization, against the count in Valkey.
 *
 * Over either one the ingest answers 429 with Retry-After, which SDKs honor
 * by waiting and sending again, so nothing is taken and lost. Every item
 * taken or refused is counted per organization, month and source.
 */

export type RefusalReason = 'rate_limited' | 'over_quota'

export interface Refusal {
  error: RefusalReason
  /** Seconds to wait before sending again. */
  retryAfter: number
}

/** Where the counts go: Valkey in production (ValkeyIngestUsage). */
export interface UsageCounter {
  add(
    orgId: string,
    sourceId: string | null,
    field: 'items' | RefusalReason | 'dropped' | 'sampled' | 'invalid',
    n: number,
  ): void
  itemsThisMonth(orgId: string): Promise<number>
}

export interface Gate {
  /** Null when the items may be taken (and counts them), or why not. */
  admit(scope: IngestScope, items: number): Promise<Refusal | null>
  /** Counts items taken and then left out by the source's rules. */
  leftOut(scope: IngestScope, reason: 'dropped' | 'sampled', items: number): void
  /** Counts one request refused as invalid (400 or 413) whose key was read. */
  invalid(scope: IngestScope): void
}

export interface GateOptions {
  /** Items a second per source when the source sets none; 0 for no limit. */
  defaultRate: number
  usage?: UsageCounter
  now?: () => number
  /** How long the month's count is trusted before asking Valkey again. */
  usageTtlMs?: number
}

/** A bucket holds this many seconds of the rate, so a burst after a quiet spell passes. */
export const BURST_SECONDS = 10
const MAX_BUCKETS = 100_000
const MAX_RETRY_SECONDS = 3600

export function createGate(options: GateOptions): Gate {
  const now = options.now ?? Date.now
  const usageTtlMs = options.usageTtlMs ?? 5_000
  const buckets = new Map<string, { tokens: number; at: number }>()
  const months = new Map<string, { items: number; at: number }>()

  const take = (id: string, rate: number, items: number): number | null => {
    const capacity = rate * BURST_SECONDS
    const t = now()
    const bucket = buckets.get(id) ?? { tokens: capacity, at: t }
    bucket.tokens = Math.min(capacity, bucket.tokens + ((t - bucket.at) / 1000) * rate)
    bucket.at = t
    if (!buckets.has(id)) {
      if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value ?? '')
      buckets.set(id, bucket)
    }
    // A batch bigger than the whole bucket passes once the bucket is full, then the source waits.
    if (bucket.tokens < Math.min(items, capacity)) {
      return Math.max(1, Math.ceil((Math.min(items, capacity) - bucket.tokens) / rate))
    }
    bucket.tokens -= items
    return null
  }

  const monthItems = async (orgId: string): Promise<number> => {
    const cached = months.get(orgId)
    if (cached && now() - cached.at < usageTtlMs) return cached.items
    const items = (await options.usage?.itemsThisMonth(orgId)) ?? 0
    months.set(orgId, { items, at: now() })
    return items
  }

  const secondsToNextMonth = () => {
    const d = new Date(now())
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
    return Math.min(MAX_RETRY_SECONDS, Math.max(1, Math.ceil((next - now()) / 1000)))
  }

  const refuse = (scope: IngestScope, items: number, refusal: Refusal) => {
    options.usage?.add(scope.org_id, scope.source_id, refusal.error, items)
    return refusal
  }

  return {
    async admit(scope, items) {
      if (items <= 0) return null
      const quota = scope.monthly_quota ?? null
      if (quota !== null && options.usage) {
        const used = await monthItems(scope.org_id)
        if (used + items > quota) {
          return refuse(scope, items, { error: 'over_quota', retryAfter: secondsToNextMonth() })
        }
      }
      const rate = scope.rate_limit ?? options.defaultRate
      if (rate > 0) {
        const wait = take(scope.source_id ?? scope.project_id, rate, items)
        if (wait !== null) return refuse(scope, items, { error: 'rate_limited', retryAfter: wait })
      }
      options.usage?.add(scope.org_id, scope.source_id, 'items', items)
      const cached = months.get(scope.org_id)
      if (cached) cached.items += items
      return null
    },
    leftOut(scope, reason, items) {
      if (items > 0) options.usage?.add(scope.org_id, scope.source_id, reason, items)
    },
    invalid(scope) {
      options.usage?.add(scope.org_id, scope.source_id, 'invalid', 1)
    },
  }
}

/** No limits and no counts: tests and installs that pass no gate. */
export const OPEN_GATE: Gate = { admit: async () => null, leftOut: () => {}, invalid: () => {} }
