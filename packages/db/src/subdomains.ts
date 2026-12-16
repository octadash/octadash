import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

/** A domain's names are read once a day. */
const SCAN_EVERY_MS = 23 * 60 * 60_000

/** At most this many names are kept per domain read, the most recent certificates first. */
export const MAX_SUBDOMAINS_PER_DOMAIN = 1000

export interface Subdomain {
  id: string
  domain: string
  host: string
  projectId: string | null
  ignored: boolean
  /** Found after its domain's first read. */
  isNew: boolean
  firstSeenAt: Date
  lastSeenAt: Date
}

const toSubdomain = (row: {
  id: string
  domain: string
  host: string
  project_id: string | null
  ignored: boolean
  baseline: boolean
  first_seen_at: Date
  last_seen_at: Date
}): Subdomain => ({
  id: row.id,
  domain: row.domain,
  host: row.host,
  projectId: row.project_id,
  ignored: row.ignored,
  isNew: !row.baseline,
  firstSeenAt: row.first_seen_at,
  lastSeenAt: row.last_seen_at,
})

/** Notes which registered domains a product's monitors use now. */
export async function setProjectDomains(
  db: Db,
  orgId: string,
  projectId: string,
  domains: string[],
) {
  await db.transaction().execute(async (tx) => {
    await tx.deleteFrom('project_domain').where('project_id', '=', projectId).execute()
    if (domains.length > 0)
      await tx
        .insertInto('project_domain')
        .values(
          [...new Set(domains)].map((domain) => ({ project_id: projectId, org_id: orgId, domain })),
        )
        .execute()
  })
}

/** Whether a domain's names are due to be read again. */
export async function subdomainScanDue(db: Db, orgId: string, domain: string, at: Date) {
  const row = await db
    .selectFrom('subdomain_scan')
    .select('scanned_at')
    .where('org_id', '=', orgId)
    .where('domain', '=', domain)
    .executeTakeFirst()
  return !row || row.scanned_at.getTime() < at.getTime() - SCAN_EVERY_MS
}

/**
 * Keeps the names read for one domain. The first read of a domain is its
 * baseline: none of those names is "new". Names seen before only move
 * `last_seen_at`; a name no longer in the logs stays (it may still resolve).
 */
export async function recordSubdomainScan(
  db: Db,
  input: { orgId: string; domain: string; hosts: string[]; at: Date },
) {
  await db.transaction().execute(async (tx) => {
    const scanned = await tx
      .selectFrom('subdomain_scan')
      .select('scanned_at')
      .where('org_id', '=', input.orgId)
      .where('domain', '=', input.domain)
      .executeTakeFirst()
    const hosts = [...new Set(input.hosts)].slice(0, MAX_SUBDOMAINS_PER_DOMAIN)
    if (hosts.length > 0)
      await tx
        .insertInto('subdomain')
        .values(
          hosts.map((host) => ({
            id: uuidv7(),
            org_id: input.orgId,
            domain: input.domain,
            host,
            baseline: !scanned,
            first_seen_at: input.at,
            last_seen_at: input.at,
          })),
        )
        .onConflict((oc) => oc.columns(['org_id', 'host']).doUpdateSet({ last_seen_at: input.at }))
        .execute()
    await tx
      .insertInto('subdomain_scan')
      .values({ org_id: input.orgId, domain: input.domain, scanned_at: input.at })
      .onConflict((oc) => oc.columns(['org_id', 'domain']).doUpdateSet({ scanned_at: input.at }))
      .execute()
  })
}

/**
 * Gives each name a monitor watches to that monitor's product, when nobody
 * assigned or set it aside yet: the monitor already says whose it is.
 */
export async function assignMonitoredSubdomains(
  db: Db,
  orgId: string,
  monitored: { host: string; projectId: string }[],
) {
  for (const { host, projectId } of monitored) {
    await db
      .updateTable('subdomain')
      .set({ project_id: projectId })
      .where('org_id', '=', orgId)
      .where('host', '=', host)
      .where('project_id', 'is', null)
      .where('ignored', '=', false)
      .execute()
  }
}

/** The names under some domains of an organization. */
export async function subdomainsOfDomains(db: Db, orgId: string, domains: string[]) {
  if (domains.length === 0) return []
  const rows = await db
    .selectFrom('subdomain')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('domain', 'in', domains)
    .orderBy('host')
    .execute()
  return rows.map(toSubdomain)
}

/**
 * The names some products (null: every one) see: the ones assigned to them,
 * and the ones not assigned yet under the domains their monitors use.
 */
export async function listSubdomains(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
): Promise<Subdomain[]> {
  if (projectIds?.length === 0) return []
  let query = db.selectFrom('subdomain').selectAll().where('org_id', '=', orgId)
  if (projectIds)
    query = query.where((eb) =>
      eb.or([
        eb('project_id', 'in', projectIds),
        eb.and([
          eb('project_id', 'is', null),
          eb(
            'domain',
            'in',
            eb
              .selectFrom('project_domain')
              .select('project_domain.domain')
              .where('project_domain.project_id', 'in', projectIds),
          ),
        ]),
      ]),
    )
  const rows = await query.orderBy('domain').orderBy('host').execute()
  return rows.map(toSubdomain)
}

export type SubdomainTarget =
  | { projectId: string }
  | { ignored: true }
  /** Back to "found, not assigned". */
  | { unassigned: true }

/**
 * Assigns names to a product, sets them aside or puts them back as not
 * assigned. Only the organization's names and products. Returns how many changed.
 */
export async function setSubdomains(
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
    .updateTable('subdomain')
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
