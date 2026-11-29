import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import {
  type BundleState,
  bundleStateKey,
  chunkKey,
  chunkPrefix,
  type UploadJob,
} from '@octadash/db'
import type { EventSink } from '@octadash/queue'
import type { FileStore } from '@octadash/storage'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { TokenResolver } from './keys'
import { maskDeep } from './received'

/**
 * The part of Sentry's web API that builds use: sentry-cli, the Sentry
 * bundler plugins (Next.js, Vite, webpack...) and @sentry/react-native upload
 * source maps as artifact bundles, and create releases and deploys. People
 * point SENTRY_URL at the ingest and use an Octadash API token with write on
 * errors as SENTRY_AUTH_TOKEN; nothing else changes.
 *
 * The upload is sentry-cli's chunked protocol: it asks for the options, sends
 * the bundle in sha1-named chunks, then asks to assemble it. Chunks go to file
 * storage at once; the worker puts the bundle together and unpacks it (the
 * request path still touches no database). Release calls are answered here
 * and kept in `received` by the worker.
 */

/** Chunks as sentry-cli expects them (Sentry's own values). */
export const CHUNK_SIZE = 8 * 1024 * 1024
const CHUNKS_PER_REQUEST = 4
const MAX_REQUEST_SIZE = 32 * 1024 * 1024
/** A whole bundle the worker reads into memory. */
export const MAX_BUNDLE_BYTES = 256 * 1024 * 1024
/** An `assembling` state older than this is taken as lost (a worker restarted) and queued again. */
const ASSEMBLING_TIMEOUT_MS = 15 * 60_000
/** Chunks named in one assemble call. */
const MAX_CHUNKS = MAX_BUNDLE_BYTES / CHUNK_SIZE
const SHA1 = /^[0-9a-f]{40}$/

export interface SentryApiDeps {
  sink: EventSink
  tokens?: TokenResolver
  files?: FileStore
  now: () => number
  onError?: (err: unknown) => void
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const detail = (c: Context, status: 400 | 401 | 403 | 413 | 429 | 503, text: string) =>
  c.json({ detail: text }, status)
const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''
const slugs = (value: unknown) =>
  (Array.isArray(value) ? value : [])
    .map((v) => text(v, 100))
    .filter(Boolean)
    .slice(0, 50)

export function sentryApi(app: Hono, deps: SentryApiDeps) {
  /** The token's organization, or the answer sentry-cli shows. The org in the path is not used. */
  const orgOf = async (c: Context): Promise<string | Response> => {
    const token = c.req.header('authorization')?.match(/^(?:Bearer|Token)\s+(\S+)$/i)?.[1]
    if (!token || !deps.tokens) return detail(c, 401, 'Use an Octadash API token.')
    let found: Awaited<ReturnType<TokenResolver['resolve']>>
    try {
      found = await deps.tokens.resolve(token)
    } catch (err) {
      deps.onError?.(err)
      return detail(c, 503, 'Octadash could not check the token. Try again.')
    }
    if (!found) return detail(c, 401, 'Invalid token.')
    if (!found.canUpload) {
      return detail(c, 403, 'This token needs write access to Errors to upload source maps.')
    }
    return found.orgId
  }
  const storeOf = (c: Context): FileStore | Response =>
    deps.files ?? detail(c, 503, 'Octadash has no file storage set (STORAGE_*).')

  const base = '/api/0/organizations/:org'

  app.get(`${base}/chunk-upload/`, async (c) => {
    const org = await orgOf(c)
    if (org instanceof Response) return org
    return c.json({
      // Relative: sentry-cli adds it to SENTRY_URL and its /api/0, so a proxy in front never matters.
      url: `/organizations/${encodeURIComponent(c.req.param('org'))}/chunk-upload/`,
      chunkSize: CHUNK_SIZE,
      chunksPerRequest: CHUNKS_PER_REQUEST,
      maxRequestSize: MAX_REQUEST_SIZE,
      maxFileSize: MAX_BUNDLE_BYTES,
      maxWait: 600,
      hashAlgorithm: 'sha1',
      concurrency: 4,
      compression: ['gzip'],
      // Older sentry-cli 2.x picks artifact bundles from this list.
      accept: ['artifact_bundles', 'artifact_bundles_v2'],
    })
  })

  app.post(
    `${base}/chunk-upload/`,
    bodyLimit({
      maxSize: MAX_REQUEST_SIZE + 1024 * 1024,
      onError: (c) => detail(c, 413, 'Request too large.'),
    }),
    async (c) => {
      const org = await orgOf(c)
      if (org instanceof Response) return org
      const store = storeOf(c)
      if (store instanceof Response) return store
      let form: Record<string, unknown>
      try {
        form = await c.req.parseBody({ all: true })
      } catch {
        return detail(c, 400, 'Expected multipart chunks.')
      }
      const parts: { file: File; gzip: boolean }[] = []
      for (const [name, gzip] of [
        ['file', false],
        ['file_gzip', true],
      ] as const) {
        const value = form[name]
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item instanceof File) parts.push({ file: item, gzip })
        }
      }
      if (parts.length > CHUNKS_PER_REQUEST * 4) return detail(c, 400, 'Too many chunks.')
      const today = day(deps.now())
      for (const { file, gzip } of parts) {
        const sha1 = file.name.toLowerCase()
        if (!SHA1.test(sha1)) return detail(c, 400, 'A chunk is named by its sha1.')
        let body = new Uint8Array(await file.arrayBuffer())
        if (gzip) {
          try {
            body = new Uint8Array(gunzipSync(body, { maxOutputLength: CHUNK_SIZE * 2 }))
          } catch {
            return detail(c, 400, 'A chunk is not valid gzip.')
          }
        }
        if (createHash('sha1').update(body).digest('hex') !== sha1) {
          return detail(c, 400, 'A chunk does not match its sha1.')
        }
        try {
          await store.put(chunkKey(today, org, sha1), body, 'application/octet-stream')
        } catch (err) {
          deps.onError?.(err)
          return detail(c, 503, 'File storage did not answer. Try again.')
        }
      }
      return c.body(null, 200)
    },
  )

  app.post(`${base}/artifactbundle/assemble/`, async (c) => {
    const org = await orgOf(c)
    if (org instanceof Response) return org
    const store = storeOf(c)
    if (store instanceof Response) return store
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const checksum = text(body?.checksum, 40).toLowerCase()
    const chunks = Array.isArray(body?.chunks)
      ? [...new Set((body.chunks as unknown[]).map((v) => text(v, 40).toLowerCase()))]
      : []
    if (!SHA1.test(checksum) || chunks.length > MAX_CHUNKS || !chunks.every((s) => SHA1.test(s))) {
      return detail(c, 400, 'Expected a sha1 checksum and the sha1 of each chunk.')
    }
    const answer = (state: string, missingChunks: string[] = [], why?: string) =>
      c.json(why ? { state, missingChunks, detail: why } : { state, missingChunks })
    try {
      const saved = await store.get(bundleStateKey(org, checksum))
      if (saved) {
        const state = JSON.parse(new TextDecoder().decode(saved)) as BundleState
        if (state.state === 'ok') return answer('ok')
        if (state.state === 'error') return answer('error', [], state.detail)
        if (deps.now() - state.at < ASSEMBLING_TIMEOUT_MS) return answer('assembling')
      }
      // Chunks sent today or yesterday (an upload that crossed midnight).
      const found = new Map<string, string>()
      for (const d of [day(deps.now()), day(deps.now() - 86_400_000)]) {
        const prefix = chunkPrefix(d, org)
        let after: string | undefined
        for (let page = 0; page < 50; page++) {
          const listed = await store.list(prefix, after)
          for (const f of listed.files) found.set(f.key.slice(prefix.length), f.key)
          if (!listed.next) break
          after = listed.next
        }
      }
      const missing = chunks.filter((sha1) => !found.has(sha1))
      if (missing.length > 0 || chunks.length === 0) return answer('not_found', missing)
      if (deps.sink.isFull('uploads')) {
        return detail(c, 429, 'Octadash is busy. Try again in a minute.')
      }
      const job: UploadJob = {
        type: 'artifact_bundle',
        orgId: org,
        checksum,
        chunks: chunks.map((sha1) => found.get(sha1) ?? ''),
        projects: slugs(body?.projects),
        release: text(body?.version, 250) || null,
        dist: text(body?.dist, 64) || null,
        at: deps.now(),
      }
      const state: BundleState = { state: 'assembling', at: deps.now() }
      await store.put(
        bundleStateKey(org, checksum),
        new TextEncoder().encode(JSON.stringify(state)),
        'application/json',
      )
      await deps.sink.write('uploads', [job])
      return answer('created')
    } catch (err) {
      deps.onError?.(err)
      return detail(c, 503, 'Octadash could not take the upload. Try again.')
    }
  })

  /**
   * Releases and deploys: sentry-cli and the bundler plugins create a release,
   * set its commits, finalize it and add a deploy. Each call is answered as
   * Sentry would and kept in `received` for the area that will read releases.
   */
  const release = (version: string, body: Record<string, unknown> | null) => ({
    version,
    url: null,
    dateCreated: new Date(deps.now()).toISOString(),
    dateReleased: text(body?.dateReleased, 40) || null,
    newGroups: 0,
    projects: slugs(body?.projects).map((slug) => ({ slug, name: slug })),
  })
  const keep = async (c: Context, kind: string, body: unknown, projects: string[]) => {
    const org = await orgOf(c)
    if (org instanceof Response) return org
    if (deps.sink.isFull('uploads'))
      return detail(c, 429, 'Octadash is busy. Try again in a minute.')
    // Commits carry their authors' e-mails: masked like everything kept.
    const masked = maskDeep(org, body)
    const job: UploadJob = {
      type: 'release',
      orgId: org,
      kind,
      projects,
      body: masked.value,
      bytes: JSON.stringify(body ?? null).length,
      masked: masked.masked,
      at: deps.now(),
    }
    try {
      await deps.sink.write('uploads', [job])
    } catch (err) {
      deps.onError?.(err)
      return detail(c, 503, 'Octadash could not take the call. Try again.')
    }
    return null
  }
  const json = async (c: Context) =>
    (await c.req.json().catch(() => null)) as Record<string, unknown> | null

  const newRelease = async (c: Context) => {
    const body = await json(c)
    const version = text(body?.version, 250)
    if (!version) return detail(c, 400, 'A release needs a version.')
    const projects = c.req.param('project') ? [c.req.param('project') ?? ''] : slugs(body?.projects)
    const failed = await keep(c, 'sentry.release', { ...body, version }, projects)
    return failed ?? c.json(release(version, { ...body, projects }), 201)
  }
  app.post(`${base}/releases/`, newRelease)
  app.post('/api/0/projects/:org/:project/releases/', newRelease)

  app.put(`${base}/releases/:version/`, async (c) => {
    const body = await json(c)
    const version = c.req.param('version')
    const failed = await keep(c, 'sentry.release', { ...body, version }, slugs(body?.projects))
    return failed ?? c.json(release(version, body))
  })
  app.post(`${base}/releases/:version/deploys/`, async (c) => {
    const body = await json(c)
    const version = c.req.param('version')
    const failed = await keep(c, 'sentry.deploy', { ...body, version }, slugs(body?.projects))
    return failed ?? c.json({ id: String(deps.now()), ...body }, 201)
  })

  // Reads sentry-cli makes on the way. Octadash does not list releases yet, so they answer empty.
  const read = (answer: (c: Context) => Response) => async (c: Context) => {
    const org = await orgOf(c)
    return org instanceof Response ? org : answer(c)
  }
  app.get(
    `${base}/releases/:version/`,
    read((c) => c.json(release(c.req.param('version') ?? '', null))),
  )
  app.get(
    `${base}/releases/`,
    read((c) => c.json([])),
  )
  app.get(
    `${base}/releases/:version/deploys/`,
    read((c) => c.json([])),
  )
  app.get(
    `${base}/releases/:version/commits/`,
    read((c) => c.json([])),
  )
  app.get(
    `${base}/releases/:version/previous-with-commits/`,
    read((c) => c.json({})),
  )
  app.get(
    `${base}/repos/`,
    read((c) => c.json([])),
  )
}
