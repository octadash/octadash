import { sql } from 'kysely'
import type { Db } from './client'

/** An app of an app store account, as the panel and the worker read it. */
export interface StoreAppRow {
  connectionId: string
  id: string
  orgId: string
  projectId: string | null
  name: string
  bundleId: string
  sku: string
  ongoingRequest: string | null
  snapshotRequest: string | null
  requestedAt: Date | null
  requestError: string | null
  /** The last day with rows ("2026-11-29"); null while the store makes the first files. */
  dataThrough: string | null
  importedAt: Date | null
  seenAt: Date
  goneAt: Date | null
}

function selectApps(db: Db) {
  return db
    .selectFrom('store_app')
    .select([
      'connection_id',
      'id',
      'org_id',
      'project_id',
      'name',
      'bundle_id',
      'sku',
      'ongoing_request',
      'snapshot_request',
      'requested_at',
      'request_error',
      sql<string | null>`to_char(data_through, 'YYYY-MM-DD')`.as('through'),
      'imported_at',
      'seen_at',
      'gone_at',
    ])
}

type Raw = Awaited<ReturnType<ReturnType<typeof selectApps>['execute']>>[number]

const toRow = (r: Raw): StoreAppRow => ({
  connectionId: r.connection_id,
  id: r.id,
  orgId: r.org_id,
  projectId: r.project_id,
  name: r.name,
  bundleId: r.bundle_id,
  sku: r.sku,
  ongoingRequest: r.ongoing_request,
  snapshotRequest: r.snapshot_request,
  requestedAt: r.requested_at,
  requestError: r.request_error,
  dataThrough: r.through,
  importedAt: r.imported_at,
  seenAt: r.seen_at,
  goneAt: r.gone_at,
})

/** Every app an account listed, gone ones included, by name. */
export async function listConnectionApps(db: Db, connectionId: string): Promise<StoreAppRow[]> {
  const rows = await selectApps(db)
    .where('connection_id', '=', connectionId)
    .orderBy('name')
    .execute()
  return rows.map(toRow)
}

/** Every app of an organization (all its store accounts), gone ones included. */
export async function listOrgApps(db: Db, orgId: string): Promise<StoreAppRow[]> {
  const rows = await selectApps(db).where('org_id', '=', orgId).orderBy('name').execute()
  return rows.map(toRow)
}

/** The apps of these products. */
export async function listProductApps(
  db: Db,
  orgId: string,
  projectIds: string[],
): Promise<StoreAppRow[]> {
  if (projectIds.length === 0) return []
  const rows = await selectApps(db)
    .where('org_id', '=', orgId)
    .where('project_id', 'in', projectIds)
    .orderBy('name')
    .execute()
  return rows.map(toRow)
}

/** Saves the apps one read listed, and marks gone the ones it no longer lists. Never touches the product a person set. */
export async function saveStoreApps(
  db: Db,
  orgId: string,
  connectionId: string,
  apps: { id: string; name: string; bundleId: string; sku: string }[],
  at: Date,
) {
  if (apps.length > 0)
    await db
      .insertInto('store_app')
      .values(
        apps.map((a) => ({
          connection_id: connectionId,
          id: a.id,
          org_id: orgId,
          name: a.name.slice(0, 200),
          bundle_id: a.bundleId.slice(0, 200),
          sku: a.sku.slice(0, 200),
          seen_at: at,
          gone_at: null,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['connection_id', 'id']).doUpdateSet((eb) => ({
          name: eb.ref('excluded.name'),
          bundle_id: eb.ref('excluded.bundle_id'),
          sku: eb.ref('excluded.sku'),
          seen_at: eb.ref('excluded.seen_at'),
          gone_at: null,
        })),
      )
      .execute()
  let gone = db
    .updateTable('store_app')
    .set({ gone_at: at })
    .where('connection_id', '=', connectionId)
    .where('gone_at', 'is', null)
  if (apps.length > 0)
    gone = gone.where(
      'id',
      'not in',
      apps.map((a) => a.id),
    )
  await gone.execute()
}

/** "This is <product>'s": the product of these apps, or null for none. Returns how many changed. */
export async function setStoreAppProduct(
  db: Db,
  orgId: string,
  connectionId: string,
  appIds: string[],
  projectId: string | null,
): Promise<number> {
  if (appIds.length === 0) return 0
  const result = await db
    .updateTable('store_app')
    .set({ project_id: projectId })
    .where('org_id', '=', orgId)
    .where('connection_id', '=', connectionId)
    .where('id', 'in', appIds)
    .executeTakeFirst()
  return Number(result.numUpdatedRows)
}

/** What asking the store for an app's reports gave: the requests, or why it failed. */
export async function markStoreRequests(
  db: Db,
  connectionId: string,
  appId: string,
  patch: {
    ongoing?: string | null
    snapshot?: string | null
    requestedAt?: Date
    error?: string | null
  },
) {
  await db
    .updateTable('store_app')
    .set({
      ...(patch.ongoing !== undefined ? { ongoing_request: patch.ongoing } : {}),
      ...(patch.snapshot !== undefined ? { snapshot_request: patch.snapshot } : {}),
      ...(patch.requestedAt ? { requested_at: patch.requestedAt } : {}),
      ...(patch.error !== undefined ? { request_error: patch.error?.slice(0, 500) ?? null } : {}),
    })
    .where('connection_id', '=', connectionId)
    .where('id', '=', appId)
    .execute()
}

/** After a read: the last day with rows, never moved back. */
export async function markStoreImported(
  db: Db,
  connectionId: string,
  appId: string,
  through: string | null,
  at: Date,
) {
  await db
    .updateTable('store_app')
    .set({
      imported_at: at,
      ...(through
        ? {
            data_through: sql<string>`greatest(coalesce(data_through, ${through}::date), ${through}::date)`,
          }
        : {}),
    })
    .where('connection_id', '=', connectionId)
    .where('id', '=', appId)
    .execute()
}

/** The deliveries of an app already read, by instance id. */
export async function importedInstances(
  db: Db,
  connectionId: string,
  appId: string,
): Promise<Set<string>> {
  const rows = await db
    .selectFrom('store_import')
    .select('instance_id')
    .where('connection_id', '=', connectionId)
    .where('app_id', '=', appId)
    .execute()
  return new Set(rows.map((r) => r.instance_id))
}

export async function recordStoreImport(
  db: Db,
  input: {
    connectionId: string
    appId: string
    instanceId: string
    report: string
    processingDate: string
    rows: number
  },
) {
  await db
    .insertInto('store_import')
    .values({
      connection_id: input.connectionId,
      app_id: input.appId,
      instance_id: input.instanceId,
      report: input.report.slice(0, 200),
      processing_date: input.processingDate,
      rows: input.rows,
    })
    .onConflict((oc) =>
      oc
        .columns(['connection_id', 'app_id', 'instance_id'])
        .doUpdateSet({ rows: input.rows, at: new Date() }),
    )
    .execute()
}

/** The hash of each day's rows of a report, as last kept, by day ("2026-11-30"). */
export async function storeDayHashes(
  db: Db,
  connectionId: string,
  appId: string,
  report: string,
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('store_day')
    .select([sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day'), 'hash'])
    .where('connection_id', '=', connectionId)
    .where('app_id', '=', appId)
    .where('report', '=', report)
    .execute()
  return new Map(rows.map((r) => [r.day, r.hash]))
}

/** After keeping the rows of these days: their new hashes. */
export async function saveStoreDayHashes(
  db: Db,
  connectionId: string,
  appId: string,
  report: string,
  hashes: Map<string, string>,
) {
  if (hashes.size === 0) return
  await db
    .insertInto('store_day')
    .values(
      [...hashes].map(([day, hash]) => ({
        connection_id: connectionId,
        app_id: appId,
        report: report.slice(0, 200),
        day,
        hash,
      })),
    )
    .onConflict((oc) =>
      oc
        .columns(['connection_id', 'app_id', 'report', 'day'])
        .doUpdateSet((eb) => ({ hash: eb.ref('excluded.hash'), at: new Date() })),
    )
    .execute()
}

/** A warning on a store account that does not stop the reads, or null to clear it. */
export async function setConnectionNotice(db: Db, connectionId: string, notice: string | null) {
  await db
    .updateTable('connection')
    .set({ notice: notice?.slice(0, 500) ?? null })
    .where('id', '=', connectionId)
    .execute()
}
