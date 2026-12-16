import type { IngestRules, ScriptSurvey, VisitorMode } from '@octadash/db'

/** The product and source a public key sends data for. */
export interface IngestScope {
  org_id: string
  project_id: string
  /** Null for a product key from before sources. */
  source_id: string | null
  /** How the source counts visitors; `daily` for a key from before sources. */
  visitor_mode: VisitorMode
  /** The source's platform (node, nextjs, mobile...), which says `client` when an event does not. */
  platform?: string
  /** Items a second the source may send; null or absent: the install's default; 0: no limit. */
  rate_limit?: number | null
  /** Items a month the organization takes; null or absent: no quota. */
  monthly_quota?: number | null
  /** The product's active surveys; the answer to a page view gives them to the browser script. */
  surveys?: ScriptSurvey[] | null
  /** The source's sampling and drop rules; absent keeps everything. */
  ingest_rules?: IngestRules
  /** The product keeps person profiles (`$set`, `$set_once`, a timeline per person). */
  person_profiles?: boolean
  /** The product captures clicks with the browser script; the answer to a page view tells it. */
  click_capture?: boolean
}

export interface KeyResolver {
  resolve(publicKey: string): Promise<IngestScope | null>
}

/** Resolves a heartbeat token to its monitor id. */
export interface HeartbeatResolver {
  resolve(token: string): Promise<string | null>
}

export interface CacheOptions {
  /** How long a known value is trusted without asking Postgres again. Revoking takes up to this long. */
  ttlMs?: number
  /** How long an unknown value is remembered, so garbage does not reach Postgres every time. */
  negativeTtlMs?: number
  maxEntries?: number
  now?: () => number
}

/**
 * Wraps a Postgres lookup with an in-memory cache. A busy product costs one
 * query a minute, not one per request, and concurrent misses for the same
 * value share one query. Values that fail `format` never reach the lookup.
 */
function cachedLookup<T>(
  format: RegExp,
  lookup: (value: string) => Promise<T | null>,
  options: CacheOptions = {},
): (value: string) => Promise<T | null> {
  const ttlMs = options.ttlMs ?? 60_000
  const negativeTtlMs = options.negativeTtlMs ?? 30_000
  const maxEntries = options.maxEntries ?? 10_000
  const now = options.now ?? Date.now
  const cache = new Map<string, { found: T | null; expires: number }>()
  const inflight = new Map<string, Promise<T | null>>()

  return async (value) => {
    if (!format.test(value)) return null
    const hit = cache.get(value)
    if (hit && hit.expires > now()) return hit.found
    const pending = inflight.get(value)
    if (pending) return pending
    const promise = lookup(value)
      .then((found) => {
        if (cache.size >= maxEntries) cache.delete(cache.keys().next().value ?? '')
        cache.set(value, { found, expires: now() + (found ? ttlMs : negativeTtlMs) })
        return found
      })
      .finally(() => inflight.delete(value))
    inflight.set(value, promise)
    return promise
  }
}

export function cachedResolver(
  lookup: (publicKey: string) => Promise<IngestScope | undefined>,
  options: CacheOptions = {},
): KeyResolver {
  const resolve = cachedLookup(
    /^[0-9a-f]{32}$/,
    async (publicKey) => {
      const found = await lookup(publicKey)
      return found
        ? {
            org_id: found.org_id,
            project_id: found.project_id,
            source_id: found.source_id,
            visitor_mode: found.visitor_mode,
            platform: found.platform ?? '',
            rate_limit: found.rate_limit ?? null,
            monthly_quota: found.monthly_quota ?? null,
            ingest_rules: found.ingest_rules ?? {},
            person_profiles: found.person_profiles ?? false,
            click_capture: found.click_capture ?? false,
            surveys: found.surveys ?? [],
          }
        : null
    },
    options,
  )
  return { resolve }
}

export function cachedHeartbeatResolver(
  lookup: (token: string) => Promise<{ id: string } | undefined>,
  options: CacheOptions = {},
): HeartbeatResolver {
  const resolve = cachedLookup(
    /^[A-Za-z0-9_-]{32}$/,
    async (token) => (await lookup(token))?.id ?? null,
    options,
  )
  return { resolve }
}

/** Probe tokens (`opb_...`) to the place they check from, cached like the rest. */
export function cachedProbeResolver(
  lookup: (token: string) => Promise<{ id: string } | undefined>,
  options: CacheOptions = {},
): { resolve(token: string): Promise<string | null> } {
  const resolve = cachedLookup(
    /^opb_[A-Za-z0-9_-]{32}$/,
    async (token) => (await lookup(token))?.id ?? null,
    options,
  )
  return { resolve }
}

/** The organization an API token (`oct_...`) works for, and whether it may upload source maps. */
export interface UploadToken {
  orgId: string
  /** Needs write on errors. */
  canUpload: boolean
}

export interface TokenResolver {
  resolve(token: string): Promise<UploadToken | null>
}

/** API tokens for sentry-cli's uploads, cached like keys: revoking one takes up to a minute. */
export function cachedTokenResolver(
  lookup: (token: string) => Promise<UploadToken | null>,
  options: CacheOptions = {},
): TokenResolver {
  return { resolve: cachedLookup(/^oct_[A-Za-z0-9_-]{32}$/, lookup, options) }
}

/** Fixed keys. For tests. */
export function staticResolver(keys: Record<string, IngestScope>): KeyResolver {
  return { resolve: async (publicKey) => keys[publicKey] ?? null }
}
