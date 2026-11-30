import { decryptSecret, type Logger } from '@octadash/core'
import {
  type ClickHouseClient,
  type ConnectionRow,
  type Db,
  importedInstances,
  insertStoreRows,
  listAllConnections,
  listConnectionApps,
  markConnection,
  markStoreImported,
  markStoreRequests,
  recordStoreImport,
  type StoreAppRow,
  type StoreRowInput,
  saveStoreApps,
} from '@octadash/db'
import {
  ensureRequests,
  type StoreConfig,
  type StorePlatform,
  type StoreRow,
  storePlatform,
} from '@octadash/integrations'
import type { PgBoss } from 'pg-boss'

export const STORE_QUEUES = {
  /** Every three hours: the apps of each store account and the report files Apple made since. */
  sync: 'store-sync',
} as const

/** Files read per app in one run, so a long history comes over a few runs and never holds the queue. */
const FILES_PER_RUN = 400

export interface StoreDeps {
  db: Db
  clickhouse: Pick<ClickHouseClient, 'insert'>
  secret: string
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
  platform?: (id: string) => StorePlatform | undefined
  /** Rows are kept here; the default writes them to ClickHouse. */
  keep?: (rows: StoreRowInput[]) => Promise<void>
}

export function storeConfig(row: { secrets: string }, secret: string): StoreConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  const open = (key: string) => (stored[key] ? decryptSecret(stored[key], secret) : '')
  return { issuerId: open('issuerId'), keyId: open('keyId'), privateKey: open('privateKey') }
}

const ts = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

/** The rows of one file as kept: one per report row, numbered so reading the file again replaces them. */
export function storeRows(
  base: {
    orgId: string
    connectionId: string
    appId: string
    report: string
    category: string
    instance: string
    processingDate: string
    at: Date
  },
  rows: StoreRow[],
  offset = 0,
): StoreRowInput[] {
  return rows.map((r, i) => ({
    org_id: base.orgId,
    connection_id: base.connectionId,
    app_id: base.appId,
    report: base.report,
    category: base.category,
    instance: base.instance,
    processing_date: base.processingDate,
    date: r.date,
    row: offset + i,
    dims: r.dims,
    metrics: r.metrics,
    imported_at: ts(base.at),
  }))
}

export function createStores(deps: StoreDeps) {
  const now = deps.now ?? (() => new Date())
  const ctx = { fetch: deps.fetch ?? fetch }
  const platformOf = deps.platform ?? storePlatform
  const keep = deps.keep ?? ((rows) => insertStoreRows(deps.clickhouse as ClickHouseClient, rows))

  /** Asks for the reports when needed, then reads every file not read yet. */
  async function readApp(
    row: ConnectionRow,
    platform: StorePlatform,
    config: StoreConfig,
    app: StoreAppRow,
  ) {
    const at = now()
    const asked = await ensureRequests(platform, config, ctx, app.id)
    await markStoreRequests(deps.db, row.id, app.id, {
      ongoing: asked.ongoing?.id ?? null,
      snapshot: asked.snapshot?.id ?? null,
      ...(!app.requestedAt && (asked.ongoing || asked.snapshot) ? { requestedAt: at } : {}),
      error: asked.error,
    })
    const requests = [asked.snapshot, asked.ongoing].flatMap((r) => (r ? [r] : []))
    if (requests.length === 0) return
    const done = await importedInstances(deps.db, row.id, app.id)
    let files = 0
    let through: string | null = null
    for (const request of requests) {
      const reports = (await platform.reports(config, ctx, request.id)).filter((r) =>
        platform.categories.includes(r.category),
      )
      for (const report of reports) {
        const instances = (await platform.instances(config, ctx, report.id))
          .filter((i) => !done.has(i.id))
          // Oldest first: a newer delivery of the same day lands after the older one.
          .sort((a, b) => a.processingDate.localeCompare(b.processingDate))
        for (const instance of instances) {
          if (files >= FILES_PER_RUN) break
          const segments = await platform.segments(config, ctx, instance.id)
          const rows: StoreRowInput[] = []
          for (const segment of segments) {
            files++
            const read = await platform.download(segment, ctx)
            rows.push(
              ...storeRows(
                {
                  orgId: row.org_id,
                  connectionId: row.id,
                  appId: app.id,
                  report: report.name,
                  category: report.category,
                  instance: instance.id,
                  processingDate: instance.processingDate,
                  at,
                },
                read,
                rows.length,
              ),
            )
          }
          await keep(rows)
          await recordStoreImport(deps.db, {
            connectionId: row.id,
            appId: app.id,
            instanceId: instance.id,
            report: report.name,
            processingDate: instance.processingDate,
            rows: rows.length,
          })
          done.add(instance.id)
          for (const r of rows) if (!through || r.date > through) through = r.date
        }
      }
    }
    await markStoreImported(deps.db, row.id, app.id, through, at)
  }

  async function readConnection(row: ConnectionRow, platform: StorePlatform) {
    const at = now()
    try {
      const config = storeConfig(row, deps.secret)
      const apps = await platform.apps(config, ctx)
      await saveStoreApps(deps.db, row.org_id, row.id, apps, at)
      const known = await listConnectionApps(deps.db, row.id)
      for (const app of known.filter((a) => a.projectId && !a.goneAt)) {
        try {
          await readApp(row, platform, config, app)
        } catch (err) {
          const message = (err as Error).message.slice(0, 500)
          deps.log.warn({ connection: row.id, app: app.id, err: message }, 'store app read failed')
          await markStoreRequests(deps.db, row.id, app.id, { error: message })
        }
      }
      await markConnection(deps.db, row.id, {
        status: 'ok',
        lastError: null,
        syncedAt: at,
        ...(row.imported_at ? {} : { importedAt: at }),
      })
    } catch (err) {
      const message = (err as Error).message.slice(0, 500)
      deps.log.warn({ connection: row.id, err: message }, 'store read failed')
      await markConnection(deps.db, row.id, { status: 'failing', lastError: message, syncedAt: at })
    }
  }

  return {
    /** Reads every store account, or only this one. */
    async sync(connectionId?: string) {
      const connections = await listAllConnections(deps.db)
      for (const row of connections) {
        if (connectionId && row.id !== connectionId) continue
        const platform = platformOf(row.integration)
        if (platform) await readConnection(row, platform)
      }
    },
  }
}

export async function registerStoreJobs(boss: PgBoss, stores: ReturnType<typeof createStores>) {
  await boss.createQueue(STORE_QUEUES.sync, { policy: 'exclusive', expireInSeconds: 3600 })
  await boss.schedule(STORE_QUEUES.sync, '23 */3 * * *')
  await boss.work(STORE_QUEUES.sync, async () => {
    await stores.sync()
  })
}
