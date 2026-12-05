import { MAX_PROBE_RESULTS, type ProbeTargets } from '@octadash/uptime/probe'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

/** The place a probe token belongs to. */
export interface ProbeResolver {
  resolve(token: string): Promise<string | null>
}

export interface ProbeDeps {
  resolver: ProbeResolver
  /** The monitors to check, as the worker last wrote them (JSON of ProbeTargets). */
  targets(): Promise<string | null>
  /** Queues a batch of results (JSON array) from a place for the worker. */
  push(location: string, results: string): Promise<void>
}

/** No probes set up: every token is unknown. */
export const NO_PROBES: ProbeDeps = {
  resolver: { resolve: async () => null },
  targets: async () => null,
  push: async () => {},
}

/** A probe asks for the list every 30 seconds; this keeps that from reaching Valkey each time. */
const TARGETS_CACHE_MS = 5_000
const MAX_RESULTS_BYTES = 1024 * 1024

const resultSchema = z.object({
  monitor_id: z.uuid(),
  at: z.number().int().positive(),
  up: z.boolean(),
  status: z.number().int().min(0).max(999).nullable(),
  duration_ms: z.number().int().min(0).max(600_000).nullable(),
  error: z.string().max(500).nullable(),
  ip: z.string().max(64).nullable(),
  detail: z.string().max(4096).nullable().optional(),
})
const resultsSchema = z.object({ results: z.array(resultSchema).max(MAX_PROBE_RESULTS) })

/**
 * Probes in other places check the same monitors and send back what they saw
 * (see packages/uptime/src/probe.ts). Nothing here reads Postgres but the
 * token, behind a cache: the list comes from Valkey, where the worker keeps
 * it, and the results go back to Valkey for the worker.
 */
export function probeRoutes(app: Hono, deps: ProbeDeps, now: () => number) {
  let cached: { at: number; raw: string | null; version: string | null } | null = null
  const readTargets = async () => {
    if (cached && now() - cached.at < TARGETS_CACHE_MS) return cached
    const raw = await deps.targets()
    let version: string | null = null
    try {
      version = raw ? (JSON.parse(raw) as ProbeTargets).version : null
    } catch {
      version = null
    }
    cached = { at: now(), raw, version }
    return cached
  }

  const location = async (c: Context) => {
    const token =
      c.req
        .header('authorization')
        ?.match(/^Bearer\s+(.+)$/i)?.[1]
        ?.trim() ?? ''
    return deps.resolver.resolve(token)
  }

  app.get('/o/v1/probe/monitors', async (c) => {
    if (!(await location(c))) return c.json({ error: 'unknown_probe' }, 401)
    const { raw, version } = await readTargets()
    // The worker has not written the list yet (it starts within 30 seconds).
    if (!raw || !version) return c.json({ version: '', monitors: [] })
    const etag = `"${version}"`
    if (c.req.header('if-none-match') === etag) return c.body(null, 304, { etag })
    return c.body(raw, 200, { 'content-type': 'application/json', etag })
  })

  app.post(
    '/o/v1/probe/results',
    bodyLimit({
      maxSize: MAX_RESULTS_BYTES,
      onError: (c) => c.json({ error: 'too_large' }, 413),
    }),
    async (c) => {
      const place = await location(c)
      if (!place) return c.json({ error: 'unknown_probe' }, 401)
      const parsed = resultsSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: 'invalid', issues: parsed.error.issues }, 400)
      if (parsed.data.results.length > 0)
        await deps.push(place, JSON.stringify(parsed.data.results))
      return c.json({ ok: true, accepted: parsed.data.results.length })
    },
  )
}
