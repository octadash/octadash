import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'

/**
 * Source maps uploaded as artifact bundles (sentry-cli, the Sentry bundler
 * plugins, @sentry/react-native). The worker unpacks a bundle into file
 * storage and lists its files here; an error frame then finds its map by the
 * build's debug id, or by the release and the file's address.
 */

/** Where an upload's files live in file storage. Kept apart from `files/`, which the storage limit trims by day. */
export function bundlePrefix(orgId: string, checksum: string) {
  return `sourcemaps/${orgId}/${checksum}/`
}

/**
 * Where sentry-cli's chunks wait until their bundle is put together, by the
 * day they arrived (YYYY-MM-DD), so the worker can clear days nobody assembled.
 */
export const CHUNKS_PREFIX = 'sourcemaps/chunks/'
export function chunkPrefix(day: string, orgId: string) {
  return `${CHUNKS_PREFIX}${day}/${orgId}/`
}
export function chunkKey(day: string, orgId: string, sha1: string) {
  return `${chunkPrefix(day, orgId)}${sha1}`
}

/** Written last when a bundle is unpacked (`ok`) or could not be (`error`), so the ingest can answer sentry-cli. */
export function bundleStateKey(orgId: string, checksum: string) {
  return `${bundlePrefix(orgId, checksum)}state.json`
}

/** What `state.json` holds. `assembling` is written by the ingest when it queues the bundle. */
export interface BundleState {
  state: 'assembling' | 'ok' | 'error'
  /** Milliseconds since 1970, when it was written. */
  at: number
  detail?: string
}

/**
 * What the ingest queues on the `uploads` stream for the worker: a bundle to
 * put together from its chunks, or a release call from sentry-cli (new,
 * finalize, commits, deploy), kept in `received`.
 */
export type UploadJob =
  | {
      type: 'artifact_bundle'
      orgId: string
      checksum: string
      /** Storage keys of the chunks, in order. */
      chunks: string[]
      /** Product slugs sentry-cli named (SENTRY_PROJECT); none known means every product. */
      projects: string[]
      release: string | null
      dist: string | null
      at: number
    }
  | {
      type: 'release'
      orgId: string
      /** `sentry.release`, `sentry.deploy`... */
      kind: string
      projects: string[]
      /** As sent, masked (commit authors' e-mails...). */
      body: unknown
      bytes: number
      masked: number
      at: number
    }

/** A frame a source map could turn into the app's own code: JavaScript (or a React Native bundle) with a line. */
export function isMappable(frame: { abs_path?: string; lineno?: number; debug_id?: string }) {
  if (!frame.abs_path || !frame.lineno) return false
  return (
    Boolean(frame.debug_id) ||
    /^app:\/\//.test(frame.abs_path) ||
    /\.(m?js|cjs|jsbundle|bundle)([?#]|$)/.test(frame.abs_path)
  )
}

export const ARTIFACT_TYPES = [
  'source',
  'minified_source',
  'source_map',
  'indexed_ram_bundle',
] as const

/**
 * The addresses a built file may have been uploaded under, most exact first:
 * as sent, then with "~" for any host ("https://shop.example/static/app.js"
 * and "app:///index.android.bundle" become "~/static/app.js" and
 * "~/index.android.bundle"), which is what sentry-cli writes by default.
 */
export function artifactUrls(absPath: string): string[] {
  const out = [absPath]
  if (absPath.startsWith('~/')) return out
  let path = absPath.replace(/[?#].*$/, '')
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(path)
  if (scheme) path = path.slice(scheme[0].length)
  if (!path.startsWith('/')) path = `/${path}`
  const any = `~${path}`
  if (!out.includes(any)) out.push(any)
  return out
}

/** The address of a map named by a built file's `sourcemap` header, relative to the file. */
export function resolveMapUrl(fileUrl: string, sourcemap: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(sourcemap) || sourcemap.startsWith('~/')) return sourcemap
  const base = fileUrl.replace(/[?#].*$/, '')
  if (sourcemap.startsWith('/')) {
    const host = /^(~|[a-z][a-z0-9+.-]*:\/\/[^/]*)/i.exec(base)
    return `${host ? host[0] : '~'}${sourcemap}`
  }
  const dir = base.slice(0, base.lastIndexOf('/') + 1)
  const parts = `${dir}${sourcemap}`.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '.') continue
    if (part === '..' && out.length > 1) out.pop()
    else out.push(part)
  }
  return out.join('/')
}

export interface ArtifactFileInput {
  path: string
  type: string
  url: string
  debugId: string | null
  sourcemap: string
  storageKey: string
  bytes: number
}

/** Lists a bundle the worker unpacked, replacing an earlier listing of the same upload. */
export async function saveArtifactBundle(
  db: Db,
  input: {
    orgId: string
    checksum: string
    projectIds: string[]
    release: string | null
    dist: string | null
    files: ArtifactFileInput[]
  },
): Promise<string> {
  return db.transaction().execute(async (trx) => {
    const bytes = input.files.reduce((sum, f) => sum + f.bytes, 0)
    const row = await trx
      .insertInto('artifact_bundle')
      .values({
        id: uuidv7(),
        org_id: input.orgId,
        checksum: input.checksum,
        project_ids: input.projectIds,
        release: input.release,
        dist: input.dist,
        files: input.files.length,
        bytes,
      })
      .onConflict((oc) =>
        oc.columns(['org_id', 'checksum']).doUpdateSet({
          deleted_at: null,
          project_ids: input.projectIds,
          release: input.release,
          dist: input.dist,
          files: input.files.length,
          bytes,
        }),
      )
      .returning('id')
      .executeTakeFirstOrThrow()
    await trx.deleteFrom('artifact_file').where('bundle_id', '=', row.id).execute()
    for (let i = 0; i < input.files.length; i += 500) {
      await trx
        .insertInto('artifact_file')
        .values(
          input.files.slice(i, i + 500).map((f) => ({
            bundle_id: row.id,
            org_id: input.orgId,
            path: f.path,
            type: f.type,
            url: f.url,
            debug_id: f.debugId,
            sourcemap: f.sourcemap,
            storage_key: f.storageKey,
            bytes: f.bytes,
          })),
        )
        .execute()
    }
    return row.id
  })
}

export interface SourceMapHit {
  bundleId: string
  storageKey: string
  /** The map's own address, for its relative `sources`. */
  url: string
}

/** Bundles that serve a product: its own and those for every product. */
const servesProduct = (projectId: string) =>
  sql<boolean>`(b.deleted_at is null and (cardinality(b.project_ids) = 0 or ${projectId}::uuid = any(b.project_ids)))`

/**
 * The map of a built file, newest upload first: by the build's debug id, else
 * by the event's release and dist and the file's address, following the built
 * file's `sourcemap` header (or "<file>.map").
 */
export async function findSourceMap(
  db: Db,
  orgId: string,
  projectId: string,
  frame: { debugId?: string; absPath: string; release: string; dist: string },
): Promise<SourceMapHit | null> {
  if (frame.debugId) {
    const byId = await db
      .selectFrom('artifact_file as f')
      .innerJoin('artifact_bundle as b', 'b.id', 'f.bundle_id')
      .select(['f.bundle_id', 'f.storage_key', 'f.url'])
      .where('f.org_id', '=', orgId)
      .where('f.debug_id', '=', frame.debugId)
      .where('f.type', '=', 'source_map')
      .where(servesProduct(projectId))
      .orderBy('b.created_at', 'desc')
      .limit(1)
      .executeTakeFirst()
    if (byId) return { bundleId: byId.bundle_id, storageKey: byId.storage_key, url: byId.url }
  }
  if (!frame.release) return null
  const urls = artifactUrls(frame.absPath)
  const files = await db
    .selectFrom('artifact_file as f')
    .innerJoin('artifact_bundle as b', 'b.id', 'f.bundle_id')
    .select(['f.bundle_id', 'f.storage_key', 'f.url', 'f.type', 'f.sourcemap', 'b.created_at'])
    .where('f.org_id', '=', orgId)
    .where('b.release', '=', frame.release)
    .where(sql<boolean>`b.dist is not distinct from ${frame.dist || null}`)
    .where('f.url', 'in', urls)
    .where(servesProduct(projectId))
    .orderBy('b.created_at', 'desc')
    .limit(10)
    .execute()
  const built = files.find((f) => f.type !== 'source_map')
  if (!built) return null
  const wanted = artifactUrls(resolveMapUrl(built.url, built.sourcemap || `${built.url}.map`))
  const map = await db
    .selectFrom('artifact_file')
    .select(['bundle_id', 'storage_key', 'url'])
    .where('bundle_id', '=', built.bundle_id)
    .where('url', 'in', wanted)
    .limit(1)
    .executeTakeFirst()
  return map ? { bundleId: map.bundle_id, storageKey: map.storage_key, url: map.url } : null
}

/** Marks bundles as used, at most once a day each, so the list can show which builds still matter. */
export async function touchArtifactBundles(db: Db, ids: string[], at = new Date()) {
  if (ids.length === 0) return
  await db
    .updateTable('artifact_bundle')
    .set({ last_used_at: at })
    .where('id', 'in', ids)
    .where((eb) =>
      eb.or([
        eb('last_used_at', 'is', null),
        eb('last_used_at', '<', new Date(at.getTime() - 86_400_000)),
      ]),
    )
    .execute()
}

export interface ArtifactBundleInfo {
  id: string
  checksum: string
  projectIds: string[]
  release: string | null
  dist: string | null
  files: number
  maps: number
  debugIds: number
  bytes: number
  createdAt: Date
  lastUsedAt: Date | null
}

/** The uploads that serve a product (or every upload), newest first. */
export async function listArtifactBundles(
  db: Db,
  orgId: string,
  projectId?: string,
  limit = 50,
): Promise<ArtifactBundleInfo[]> {
  let query = db
    .selectFrom('artifact_bundle as b')
    .select([
      'b.id',
      'b.checksum',
      'b.project_ids',
      'b.release',
      'b.dist',
      'b.files',
      'b.bytes',
      'b.created_at',
      'b.last_used_at',
      sql<number>`(select count(*) from artifact_file f where f.bundle_id = b.id and f.type = 'source_map')`.as(
        'maps',
      ),
      sql<number>`(select count(distinct f.debug_id) from artifact_file f where f.bundle_id = b.id)`.as(
        'debug_ids',
      ),
    ])
    .where('b.org_id', '=', orgId)
    .where('b.deleted_at', 'is', null)
  if (projectId) query = query.where(servesProduct(projectId))
  const rows = await query.orderBy('b.created_at', 'desc').limit(limit).execute()
  return rows.map((r) => ({
    id: r.id,
    checksum: r.checksum,
    projectIds: r.project_ids,
    release: r.release,
    dist: r.dist,
    files: r.files,
    maps: Number(r.maps),
    debugIds: Number(r.debug_ids),
    bytes: Number(r.bytes),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }))
}

/**
 * Removes an upload from the panel at once; the worker removes its files
 * within the hour, then the row (the panel does not reach file storage).
 */
export async function deleteArtifactBundle(db: Db, orgId: string, id: string): Promise<boolean> {
  const row = await db
    .updateTable('artifact_bundle')
    .set({ deleted_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .returning('id')
    .executeTakeFirst()
  return Boolean(row)
}

/** Forgets an upload whose files the worker removed. */
export async function purgeArtifactBundle(db: Db, id: string): Promise<void> {
  await db.deleteFrom('artifact_bundle').where('id', '=', id).execute()
}

/** The ids of an organization's products named by slug (SENTRY_PROJECT); unknown slugs are left out. */
export async function projectIdsBySlug(db: Db, orgId: string, slugs: string[]): Promise<string[]> {
  if (slugs.length === 0) return []
  const rows = await db
    .selectFrom('project')
    .select('id')
    .where('org_id', '=', orgId)
    .where('slug', 'in', slugs)
    .execute()
  return rows.map((r) => r.id)
}

/** Organizations with at least one upload, so frames of the others never wait on a lookup. */
export async function orgsWithBundles(db: Db, orgIds: string[]): Promise<Set<string>> {
  if (orgIds.length === 0) return new Set()
  const rows = await db
    .selectFrom('artifact_bundle')
    .select('org_id')
    .distinct()
    .where('org_id', 'in', orgIds)
    .where('deleted_at', 'is', null)
    .execute()
  return new Set(rows.map((r) => r.org_id))
}

/**
 * Uploads whose files can go: removed in the panel, or not used by any error
 * (nor uploaded) in `days`, because their builds are long replaced.
 */
export async function staleArtifactBundles(db: Db, days: number, now = new Date(), limit = 100) {
  const before = new Date(now.getTime() - days * 86_400_000)
  return db
    .selectFrom('artifact_bundle')
    .select(['id', 'org_id', 'checksum'])
    .where((eb) =>
      eb.or([
        eb('deleted_at', 'is not', null),
        eb.and([
          eb('created_at', '<', before),
          eb.or([eb('last_used_at', 'is', null), eb('last_used_at', '<', before)]),
        ]),
      ]),
    )
    .limit(limit)
    .execute()
}
