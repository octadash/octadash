import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import type { SubdomainTarget } from './subdomains'

/** A code host's token as the panel shows it: never the token itself. */
export type CodeHostKind = 'github' | 'gitlab' | 'bitbucket'

export interface CodeHost {
  id: string
  kind: CodeHostKind
  name: string
  /** A self-managed GitLab's address; null for the host's public one. */
  baseUrl: string | null
  keyHint: string
  status: 'ok' | 'failing'
  lastError: string | null
  syncedAt: Date | null
  createdAt: Date
}

export interface CodeRepo {
  id: string
  hostId: string
  fullName: string
  defaultBranch: string
  private: boolean
  projectId: string | null
  ignored: boolean
  lockfiles: string[]
  packages: number
  scannedAt: Date | null
  scanError: string | null
  createdAt: Date
}

/** The code hosts of an organization, oldest first. */
export async function listCodeHosts(db: Db, orgId: string): Promise<CodeHost[]> {
  const rows = await db
    .selectFrom('code_host')
    .select([
      'id',
      'kind',
      'name',
      'base_url',
      'key_hint',
      'status',
      'last_error',
      'synced_at',
      'created_at',
    ])
    .where('org_id', '=', orgId)
    .orderBy('created_at')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    baseUrl: r.base_url,
    keyHint: r.key_hint,
    status: r.status,
    lastError: r.last_error,
    syncedAt: r.synced_at,
    createdAt: r.created_at,
  }))
}

/** Adds a code host with its token, already encrypted. Its repositories come with the first sync. */
export async function addCodeHost(
  db: Db,
  input: {
    orgId: string
    kind: CodeHostKind
    name: string
    baseUrl?: string | null
    secret: string
    keyHint: string
    createdBy: string
  },
): Promise<string> {
  const id = uuidv7()
  await db
    .insertInto('code_host')
    .values({
      id,
      org_id: input.orgId,
      kind: input.kind,
      name: input.name,
      base_url: input.baseUrl ?? null,
      secret: input.secret,
      key_hint: input.keyHint,
      created_by: input.createdBy,
    })
    .execute()
  return id
}

/** Removes a code host and its repositories; their findings leave on the next check. */
export async function removeCodeHost(db: Db, orgId: string, id: string): Promise<boolean> {
  const result = await db
    .deleteFrom('code_host')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

/** Code hosts due for a sync of their repositories: never synced, or not in the last `everyMs`. */
export async function codeHostsDue(db: Db, at: Date, everyMs: number) {
  return db
    .selectFrom('code_host')
    .select(['id', 'org_id', 'kind', 'base_url', 'secret'])
    .where((eb) =>
      eb.or([eb('synced_at', 'is', null), eb('synced_at', '<', new Date(at.getTime() - everyMs))]),
    )
    .orderBy('created_at')
    .execute()
}

/** A code host's token, encrypted, for the worker. */
export async function codeHostSecret(db: Db, hostId: string) {
  return db
    .selectFrom('code_host')
    .select(['kind', 'base_url', 'secret'])
    .where('id', '=', hostId)
    .executeTakeFirst()
}

/**
 * Keeps a host's repositories in step with what its token reaches now: new
 * ones come in not assigned, the ones it no longer reaches leave (with their
 * product and findings). Notes the sync as good.
 */
export async function syncCodeRepos(
  db: Db,
  host: { id: string; orgId: string },
  repos: { fullName: string; defaultBranch: string; private: boolean }[],
  at: Date,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    for (const repo of repos) {
      await tx
        .insertInto('code_repo')
        .values({
          id: uuidv7(),
          org_id: host.orgId,
          host_id: host.id,
          full_name: repo.fullName,
          default_branch: repo.defaultBranch,
          private: repo.private,
        })
        .onConflict((oc) =>
          oc.columns(['host_id', 'full_name']).doUpdateSet({
            default_branch: repo.defaultBranch,
            private: repo.private,
          }),
        )
        .execute()
    }
    let gone = tx.deleteFrom('code_repo').where('host_id', '=', host.id)
    if (repos.length > 0)
      gone = gone.where(
        'full_name',
        'not in',
        repos.map((r) => r.fullName),
      )
    await gone.execute()
    await tx
      .updateTable('code_host')
      .set({ status: 'ok', last_error: null, synced_at: at })
      .where('id', '=', host.id)
      .execute()
  })
}

/** Notes that a host's token failed (revoked, expired): its repositories stay as they were. */
export async function markCodeHostFailing(db: Db, hostId: string, error: string, at: Date) {
  await db
    .updateTable('code_host')
    .set({ status: 'failing', last_error: error.slice(0, 500), synced_at: at })
    .where('id', '=', hostId)
    .execute()
}

const toRepo = (r: {
  id: string
  host_id: string
  full_name: string
  default_branch: string
  private: boolean
  project_id: string | null
  ignored: boolean
  lockfiles: string[]
  packages: number
  scanned_at: Date | null
  scan_error: string | null
  created_at: Date
}): CodeRepo => ({
  id: r.id,
  hostId: r.host_id,
  fullName: r.full_name,
  defaultBranch: r.default_branch,
  private: r.private,
  projectId: r.project_id,
  ignored: r.ignored,
  lockfiles: r.lockfiles,
  packages: r.packages,
  scannedAt: r.scanned_at,
  scanError: r.scan_error,
  createdAt: r.created_at,
})

/**
 * The repositories of some products (null: every one), with the ones nobody
 * assigned yet, so a product's page can claim them.
 */
export async function listCodeRepos(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
): Promise<CodeRepo[]> {
  if (projectIds?.length === 0) return []
  let query = db.selectFrom('code_repo').selectAll().where('org_id', '=', orgId)
  if (projectIds)
    query = query.where((eb) =>
      eb.or([eb('project_id', 'in', projectIds), eb('project_id', 'is', null)]),
    )
  return (await query.orderBy('full_name').execute()).map(toRepo)
}

/** The repositories assigned to one product, with their host, for the worker. */
export async function productCodeRepos(db: Db, projectId: string) {
  return db
    .selectFrom('code_repo')
    .innerJoin('code_host', 'code_host.id', 'code_repo.host_id')
    .select([
      'code_repo.id',
      'code_repo.full_name',
      'code_repo.default_branch',
      'code_host.id as host_id',
      'code_host.kind',
      'code_host.base_url',
      'code_host.secret',
      'code_host.status',
    ])
    .where('code_repo.project_id', '=', projectId)
    .where('code_repo.ignored', '=', false)
    .orderBy('code_repo.full_name')
    .execute()
}

/** What one read of a repository's lockfiles found, or why it failed. */
export async function recordRepoScan(
  db: Db,
  repoId: string,
  scan: { lockfiles: string[]; packages: number } | { error: string },
  at: Date,
): Promise<void> {
  await db
    .updateTable('code_repo')
    .set(
      'error' in scan
        ? { scan_error: scan.error.slice(0, 500), scanned_at: at }
        : { lockfiles: scan.lockfiles, packages: scan.packages, scan_error: null, scanned_at: at },
    )
    .where('id', '=', repoId)
    .execute()
}

/** Gives repositories to a product, sets them aside, or puts them back as not assigned. */
export async function setCodeRepos(
  db: Db,
  orgId: string,
  ids: string[],
  target: SubdomainTarget,
): Promise<number> {
  const valid = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id))
  if (valid.length === 0) return 0
  if ('projectId' in target) {
    const project = await db
      .selectFrom('project')
      .select('id')
      .where('org_id', '=', orgId)
      .where('id', '=', target.projectId)
      .executeTakeFirst()
    if (!project) throw new Error('No such product.')
  }
  const result = await db
    .updateTable('code_repo')
    .set(
      'projectId' in target
        ? { project_id: target.projectId, ignored: false }
        : 'ignored' in target
          ? { project_id: null, ignored: true }
          : { project_id: null, ignored: false },
    )
    .where('org_id', '=', orgId)
    .where('id', 'in', valid)
    .executeTakeFirst()
  return Number(result.numUpdatedRows)
}
