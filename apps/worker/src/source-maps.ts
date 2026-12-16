import { createHash } from 'node:crypto'
import {
  FlattenMap,
  originalPositionFor,
  type SectionedSourceMapInput,
  sourceContentFor,
  type TraceMap,
} from '@jridgewell/trace-mapping'
import type { Logger } from '@octadash/core'
import {
  ARTIFACT_TYPES,
  type ArtifactFileInput,
  type BundleState,
  bundlePrefix,
  bundleStateKey,
  CHUNKS_PREFIX,
  cleanFilename,
  culpritOf,
  type DeployInput,
  defaultGrouping,
  type ErrorException,
  type ErrorFrame,
  fingerprintOf,
  groupingOf,
  isAppFile,
  isMappable,
  NO_SOURCE,
  type QueuedError,
  type ReceivedRow,
  type SourceMapHit,
  toClickHouseTime,
  type UploadJob,
} from '@octadash/db'
import { deletePrefix, type FileStore } from '@octadash/storage'
import { unzipSync } from 'fflate'

/**
 * Source maps on the worker's side. An upload (an artifact bundle from
 * sentry-cli) is put together from its chunks, checked, and unpacked into
 * file storage with a listing in Postgres. Then each error frame of a built
 * file finds its map, by the build's debug id or by release and address, and
 * becomes the app's own file, function, line and code; the issue is grouped
 * again from those, so one bug stays one issue across builds.
 */

const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024
const MAX_FILES = 20_000

export class BundleError extends Error {
  override name = 'BundleError'
}

interface Manifest {
  files?: Record<string, { type?: unknown; url?: unknown; headers?: Record<string, unknown> }>
}

const decoder = new TextDecoder()
const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest('hex')
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/

/**
 * The files of an artifact bundle: symbolic's SourceBundle, an 8-byte header
 * ("SYSB" and a version) and a zip whose offsets count that header, with
 * `manifest.json` naming each file's type, address and headers.
 */
export function readBundle(bytes: Uint8Array) {
  if (decoder.decode(bytes.subarray(0, 4)) !== 'SYSB') {
    throw new BundleError('Not an artifact bundle.')
  }
  let entries: Record<string, Uint8Array>
  let unpacked = 0
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        unpacked += file.originalSize
        if (unpacked > MAX_UNPACKED_BYTES) throw new BundleError('The bundle unpacks to over 1 GB.')
        return true
      },
    })
  } catch (err) {
    if (err instanceof BundleError) throw err
    throw new BundleError('The bundle is not a valid zip.')
  }
  const manifestBytes = entries['manifest.json']
  if (!manifestBytes) throw new BundleError('The bundle has no manifest.json.')
  let manifest: Manifest
  try {
    manifest = JSON.parse(decoder.decode(manifestBytes)) as Manifest
  } catch {
    throw new BundleError('The bundle manifest is not JSON.')
  }
  const files: {
    path: string
    type: string
    url: string
    debugId: string | null
    sourcemap: string
    body: Uint8Array
  }[] = []
  for (const [path, info] of Object.entries(manifest.files ?? {})) {
    const body = entries[path]
    if (!body || !info) continue
    const headers = Object.fromEntries(
      Object.entries(info.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')]),
    )
    const type = String(info.type ?? '')
    const debugId = (headers['debug-id'] ?? '').toLowerCase()
    files.push({
      path: path.slice(0, 1000),
      type: (ARTIFACT_TYPES as readonly string[]).includes(type) ? type : 'source',
      url: String(info.url ?? '').slice(0, 2000),
      debugId: UUID.test(debugId) ? debugId : null,
      sourcemap: (headers.sourcemap ?? headers['x-sourcemap'] ?? '').slice(0, 2000),
      body,
    })
    if (files.length > MAX_FILES) throw new BundleError(`The bundle has over ${MAX_FILES} files.`)
  }
  return files
}

export interface UploadDeps {
  store: FileStore
  projectIdsBySlug(orgId: string, slugs: string[]): Promise<string[]>
  saveBundle(input: {
    orgId: string
    checksum: string
    projectIds: string[]
    release: string | null
    dist: string | null
    files: ArtifactFileInput[]
  }): Promise<string>
  /** Keeps a release call in `received`, once per product it names (every product when none is known). */
  keepRelease(job: Extract<UploadJob, { type: 'release' }>, projectIds: string[]): Promise<void>
  /** Saves the deploy a `sentry-cli deploys new` call told, for its charts. */
  saveDeploy?(input: DeployInput): Promise<unknown>
  log: Logger
}

/**
 * The deploy in a sentry-cli `deploys new` call, for one product it named:
 * finished, in its environment, at the time it gave (or when it arrived).
 */
export function sentryDeploy(
  job: Extract<UploadJob, { type: 'release' }>,
  projectId: string,
): DeployInput | null {
  if (job.kind !== 'sentry.deploy') return null
  const body = (job.body ?? {}) as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const date = (v: unknown) => {
    const d = typeof v === 'string' ? new Date(v) : null
    return d && !Number.isNaN(d.getTime()) ? d : null
  }
  const version = text(body.version)
  const environment = text(body.environment) || 'production'
  const finished = date(body.dateFinished) ?? new Date(job.at)
  const started = date(body.dateStarted) ?? finished
  return {
    orgId: job.orgId,
    projectId,
    connectionId: null,
    source: 'sentry',
    key: `${projectId}:${version}:${environment}:${finished.toISOString()}`,
    environment,
    status: 'finished',
    version,
    message: text(body.name),
    url: /^https?:\/\//.test(text(body.url)) ? text(body.url) : null,
    startedAt: started,
    finishedAt: finished,
    data: { via: 'sentry-cli' },
  }
}

const writeState = (store: FileStore, orgId: string, checksum: string, state: BundleState) =>
  store.put(
    bundleStateKey(orgId, checksum),
    new TextEncoder().encode(JSON.stringify(state)),
    'application/json',
  )

/**
 * One job from the `uploads` stream. A bundle that cannot be read is marked
 * `error` (sentry-cli shows the reason); storage or database failures throw,
 * so the entry is read again.
 */
export async function runUpload(job: UploadJob, deps: UploadDeps) {
  if (job.type === 'release') {
    const named = await deps.projectIdsBySlug(job.orgId, job.projects)
    await deps.keepRelease(job, named)
    // A deploy names its products; one that names none Octadash knows marks no chart.
    for (const projectId of named) {
      const deploy = sentryDeploy(job, projectId)
      if (deploy && deps.saveDeploy) await deps.saveDeploy(deploy)
    }
    return
  }
  const { store } = deps
  const parts: Uint8Array[] = []
  for (const key of job.chunks) {
    const chunk = await store.get(key)
    if (!chunk) {
      // Already put together by an earlier read of this entry, or the chunks are gone.
      const state = await store.get(bundleStateKey(job.orgId, job.checksum))
      if (state && (JSON.parse(decoder.decode(state)) as BundleState).state !== 'assembling') return
      await writeState(store, job.orgId, job.checksum, {
        state: 'error',
        at: Date.now(),
        detail: 'A chunk was lost before the bundle was assembled. Upload again.',
      })
      return
    }
    parts.push(chunk)
  }
  const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  let files: ReturnType<typeof readBundle>
  try {
    if (sha1(bytes) !== job.checksum)
      throw new BundleError('The bundle does not match its checksum.')
    files = readBundle(bytes)
  } catch (err) {
    if (!(err instanceof BundleError)) throw err
    deps.log.warn({ org: job.orgId, checksum: job.checksum, err: err.message }, 'bundle refused')
    await writeState(store, job.orgId, job.checksum, {
      state: 'error',
      at: Date.now(),
      detail: err.message,
    })
    await store.delete(job.chunks)
    return
  }
  const prefix = bundlePrefix(job.orgId, job.checksum)
  const listed: ArtifactFileInput[] = []
  for (const [i, file] of files.entries()) {
    const storageKey = `${prefix}${i}`
    await store.put(storageKey, file.body, 'application/octet-stream')
    listed.push({
      path: file.path,
      type: file.type,
      url: file.url,
      debugId: file.debugId,
      sourcemap: file.sourcemap,
      storageKey,
      bytes: file.body.length,
    })
  }
  const projectIds = await deps.projectIdsBySlug(job.orgId, job.projects)
  await deps.saveBundle({
    orgId: job.orgId,
    checksum: job.checksum,
    projectIds,
    release: job.release,
    dist: job.dist,
    files: listed,
  })
  await writeState(store, job.orgId, job.checksum, { state: 'ok', at: Date.now() })
  await store.delete(job.chunks)
  deps.log.info(
    {
      org: job.orgId,
      files: listed.length,
      maps: listed.filter((f) => f.type === 'source_map').length,
    },
    'source map bundle unpacked',
  )
}

/** Days of chunks nobody assembled (an upload stopped halfway), removed after two days. */
export async function sweepChunks(store: FileStore, now: number, log: Logger) {
  const keep = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10)
  for (const folder of await store.folders(CHUNKS_PREFIX)) {
    const day = folder.slice(CHUNKS_PREFIX.length, -1)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < keep) {
      const removed = await deletePrefix(store, folder)
      log.info({ day, chunks: removed.count }, 'unassembled source map chunks removed')
    }
  }
}

/** Removes an upload's files and its state, after its listing went. */
export async function deleteBundleFiles(store: FileStore, orgId: string, checksum: string) {
  await deletePrefix(store, bundlePrefix(orgId, checksum))
}

export interface SymbolicateDeps {
  store: FileStore
  /** Of these organizations, those that uploaded anything. */
  orgsWithBundles(orgIds: string[]): Promise<Set<string>>
  findSourceMap(
    orgId: string,
    projectId: string,
    frame: { debugId?: string; absPath: string; release: string; dist: string },
  ): Promise<SourceMapHit | null>
  touch(bundleIds: string[]): Promise<void>
  log: Logger
  now?: () => number
}

/** Maps kept parsed in memory, by storage key, up to about this many bytes of map JSON. */
const MAP_CACHE_BYTES = 256 * 1024 * 1024
const LOOKUP_TTL_MS = 5 * 60_000
const LOOKUP_ENTRIES = 20_000
const CONTEXT_LINES = 5

interface CachedMap {
  map: TraceMap
  bytes: number
  lines: Map<string, string[] | null>
}

/**
 * Turns the built-file frames of a batch of error events into the app's own
 * code. A frame with no map stays as it came; a map that fails to load or
 * parse never loses the event.
 */
export function createSymbolicator(deps: SymbolicateDeps) {
  const now = deps.now ?? Date.now
  const lookups = new Map<string, { hit: SourceMapHit | null; expires: number }>()
  const orgs = new Map<string, { has: boolean; expires: number }>()
  const maps = new Map<string, CachedMap | null>()
  let mapBytes = 0

  const findMap = async (row: QueuedError, frame: ErrorFrame) => {
    const dist = row.grouping?.dist ?? ''
    const key = [
      row.org_id,
      row.project_id,
      frame.debug_id,
      frame.abs_path,
      row.release,
      dist,
    ].join('|')
    const cached = lookups.get(key)
    if (cached && cached.expires > now()) return cached.hit
    const hit = await deps.findSourceMap(row.org_id, row.project_id, {
      ...(frame.debug_id ? { debugId: frame.debug_id } : {}),
      absPath: frame.abs_path ?? '',
      release: row.release,
      dist,
    })
    if (lookups.size >= LOOKUP_ENTRIES) lookups.delete(lookups.keys().next().value ?? '')
    lookups.set(key, { hit, expires: now() + LOOKUP_TTL_MS })
    return hit
  }

  const loadMap = async (hit: SourceMapHit): Promise<CachedMap | null> => {
    if (maps.has(hit.storageKey)) {
      const found = maps.get(hit.storageKey) ?? null
      // Most recently used last.
      maps.delete(hit.storageKey)
      maps.set(hit.storageKey, found)
      return found
    }
    let entry: CachedMap | null = null
    try {
      const body = await deps.store.get(hit.storageKey)
      if (body) {
        const map = FlattenMap(decoder.decode(body) as SectionedSourceMapInput, hit.url)
        entry = { map, bytes: body.length, lines: new Map() }
      }
    } catch (err) {
      deps.log.warn(
        { key: hit.storageKey, err: err instanceof Error ? err.message : err },
        'source map not read',
      )
    }
    maps.set(hit.storageKey, entry)
    mapBytes += entry?.bytes ?? 0
    while (mapBytes > MAP_CACHE_BYTES && maps.size > 1) {
      const [oldest, value] = maps.entries().next().value as [string, CachedMap | null]
      maps.delete(oldest)
      mapBytes -= value?.bytes ?? 0
    }
    return entry
  }

  const hasBundles = async (orgIds: string[]) => {
    const unknown = orgIds.filter((id) => !((orgs.get(id)?.expires ?? 0) > now()))
    if (unknown.length > 0) {
      const found = await deps.orgsWithBundles(unknown)
      for (const id of unknown) orgs.set(id, { has: found.has(id), expires: now() + 60_000 })
    }
    return new Set(orgIds.filter((id) => orgs.get(id)?.has))
  }

  return async function symbolicate(rows: QueuedError[]): Promise<QueuedError[]> {
    const wanted = rows.filter((row) => row.grouping)
    if (wanted.length === 0) return rows.map(withoutGrouping)
    let uploaded: Set<string>
    try {
      uploaded = await hasBundles([...new Set(wanted.map((row) => row.org_id))])
    } catch (err) {
      deps.log.warn({ err: err instanceof Error ? err.message : err }, 'source maps skipped')
      return rows.map(withoutGrouping)
    }
    const used = new Set<string>()
    const out: QueuedError[] = []
    for (const row of rows) {
      if (!row.grouping || !uploaded.has(row.org_id)) {
        out.push(withoutGrouping(row))
        continue
      }
      try {
        out.push(await mapRow(row, used))
      } catch (err) {
        deps.log.warn({ err: err instanceof Error ? err.message : err }, 'source map lookup failed')
        out.push(withoutGrouping(row))
      }
    }
    if (used.size > 0) {
      await deps.touch([...used]).catch((err: unknown) => {
        deps.log.warn(
          { err: err instanceof Error ? err.message : err },
          'source map use not marked',
        )
      })
    }
    return out
  }

  async function mapRow(row: QueuedError, used: Set<string>): Promise<QueuedError> {
    const grouping = row.grouping
    const exceptions = JSON.parse(row.exception) as ErrorException[]
    let changed = false
    for (const exception of exceptions) {
      // The name a frame's position maps to is what it called: the frame inside it
      // (frames go outermost first) takes it as its function, as Sentry does.
      let calledName: string | null = null
      for (const frame of exception.frames) {
        const callerName = calledName
        calledName = null
        if (!isMappable(frame)) continue
        const hit = await findMap(row, frame)
        if (!hit) continue
        const cached = await loadMap(hit)
        if (!cached) continue
        const original = originalPositionFor(cached.map, {
          line: frame.lineno ?? 1,
          column: Math.max(0, (frame.colno ?? 1) - 1),
        })
        if (!original.source || original.line === null) continue
        calledName = original.name
        used.add(hit.bundleId)
        changed = true
        frame.minified = {
          filename: frame.filename,
          function: frame.function,
          ...(frame.lineno !== undefined ? { lineno: frame.lineno } : {}),
          ...(frame.colno !== undefined ? { colno: frame.colno } : {}),
        }
        frame.filename = cleanFilename(original.source).slice(0, 1000)
        if (callerName) frame.function = callerName.slice(0, 500)
        frame.lineno = original.line
        frame.colno = (original.column ?? 0) + 1
        frame.in_app = isAppFile(frame.filename)
        delete frame.context_line
        delete frame.pre_context
        delete frame.post_context
        const lines = linesOf(cached, original.source)
        const at = original.line - 1
        if (lines && at < lines.length) {
          frame.context_line = clip(lines[at] ?? '')
          frame.pre_context = lines.slice(Math.max(0, at - CONTEXT_LINES), at).map(clip)
          frame.post_context = lines.slice(at + 1, at + 1 + CONTEXT_LINES).map(clip)
        }
      }
    }
    const rest = withoutGrouping(row)
    if (!changed || !grouping) return rest
    return {
      ...rest,
      exception: JSON.stringify(exceptions),
      fingerprint: fingerprintOf(
        groupingOf(grouping.fingerprint, defaultGrouping(exceptions, grouping.message)),
      ),
      culprit: culpritOf(exceptions, grouping.culprit),
    }
  }
}

function linesOf(cached: CachedMap, source: string): string[] | null {
  if (!cached.lines.has(source)) {
    const content = sourceContentFor(cached.map, source)
    cached.lines.set(source, content === null ? null : content.split(/\r?\n/))
  }
  return cached.lines.get(source) ?? null
}

const clip = (line: string) => (line.length > 500 ? `${line.slice(0, 500)}…` : line)

function withoutGrouping(row: QueuedError): QueuedError {
  if (!row.grouping) return row
  const { grouping: _, ...rest } = row
  return rest
}

/** Uploads no error used for this long are removed: the builds they serve are long replaced. */
export const UNUSED_BUNDLE_DAYS = 90
export const SOURCE_MAP_QUEUE = 'source-maps'

export interface SourceMapSweepDeps {
  store: FileStore
  staleBundles(days: number): Promise<{ id: string; org_id: string; checksum: string }[]>
  purgeBundle(id: string): Promise<unknown>
  now: () => number
  log: Logger
}

/** Hourly: chunks nobody assembled, uploads removed in the panel, and those unused for 90 days. */
export async function sweepSourceMaps(deps: SourceMapSweepDeps) {
  await sweepChunks(deps.store, deps.now(), deps.log)
  for (let round = 0; round < 50; round++) {
    const stale = await deps.staleBundles(UNUSED_BUNDLE_DAYS)
    if (stale.length === 0) break
    for (const bundle of stale) {
      await deleteBundleFiles(deps.store, bundle.org_id, bundle.checksum)
      await deps.purgeBundle(bundle.id)
    }
    deps.log.info({ bundles: stale.length }, 'removed or unused source map uploads cleared')
  }
}

export async function registerSourceMapJobs(
  boss: {
    createQueue(name: string, options: object): Promise<unknown>
    schedule(name: string, cron: string): Promise<unknown>
    work(name: string, handler: () => Promise<void>): Promise<unknown>
  },
  deps: SourceMapSweepDeps,
) {
  await boss.createQueue(SOURCE_MAP_QUEUE, { policy: 'exclusive', expireInSeconds: 3600 })
  await boss.schedule(SOURCE_MAP_QUEUE, '23 * * * *')
  await boss.work(SOURCE_MAP_QUEUE, () => sweepSourceMaps(deps))
}

/**
 * Release calls kept in `received` (no area reads releases yet): one row per
 * product sentry-cli named, or per product of the organization when it named
 * none Octadash knows.
 */
export function createReleaseKeeper(deps: {
  projectIds(orgId: string): Promise<string[]>
  insert(rows: ReceivedRow[]): Promise<void>
  retentionDays: number
}) {
  return async (job: Extract<UploadJob, { type: 'release' }>, named: string[]) => {
    const projectIds = named.length > 0 ? named : await deps.projectIds(job.orgId)
    const at = toClickHouseTime(new Date(job.at))
    await deps.insert(
      projectIds.map((projectId) => ({
        org_id: job.orgId,
        project_id: projectId,
        source_id: NO_SOURCE,
        kind: job.kind,
        timestamp: at,
        received_at: at,
        payload: JSON.stringify({ body: job.body }),
        encoding: 'json',
        bytes: job.bytes,
        masked: Math.min(65_535, job.masked),
        retention_days: deps.retentionDays,
      })),
    )
  }
}
