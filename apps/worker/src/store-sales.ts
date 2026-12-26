import { createHash } from 'node:crypto'
import type { Logger } from '@octadash/core'
import {
  APP_STORE_GATEWAY,
  type ClickHouseClient,
  type ConnectionRow,
  type Db,
  insertStoreRows,
  lastStoreImport,
  linkStoreSales,
  listAllConnections,
  listConnectionApps,
  listConnectionProjects,
  listStoreVendors,
  markStoreVendor,
  PURCHASES_REPORT,
  reconcileStoreSales,
  SALES_REPORT,
  type StoreAppRow,
  type StoreVendor,
  saveStoreDayHashes,
  setStoreAppIapBy,
  storeDayHashes,
  vendorKey,
} from '@octadash/db'
import {
  type GatewayProduct,
  moneyGateway,
  type StorePlatform,
  type StoreRow,
  storePlatform,
} from '@octadash/integrations'
import type { PgBoss } from 'pg-boss'
import { connectionConfig } from './money'
import { storeConfig, storeRows } from './stores'

/**
 * What the App Store sold, into Money: reads each vendor number's daily
 * sales reports, asks RevenueCat which apps it already counts, and makes the
 * payments again when any of that changed (see @octadash/db store-sales).
 */

export const STORE_SALES_QUEUE = 'store-sales'

/** Apple keeps a daily report for a year. */
const HISTORY_DAYS = 364
/** Days asked again on every read: a report can come late or be made again. */
const RECENT_DAYS = 7
/** How often a vendor number is read, and how soon after a failure. */
const READ_MS = 3 * 60 * 60_000
const RETRY_MS = 30 * 60_000
/** RevenueCat's list of apps is asked again after this long. */
const APPS_MS = 60 * 60_000
/** Days asked at the same time. */
const AT_ONCE = 4

export interface StoreSalesDeps {
  db: Db
  clickhouse: ClickHouseClient
  secret: string
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
  platform?: (id: string) => StorePlatform | undefined
}

const dayAgo = (now: Date, days: number) =>
  new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)

/** The days to ask for now, newest first: the last week always, older ones once. */
export function daysToRead(now: Date, known: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (let i = 1; i <= HISTORY_DAYS; i++) {
    const day = dayAgo(now, i)
    if (i <= RECENT_DAYS || !known.has(day)) out.push(day)
  }
  return out
}

/** Whether a vendor number is due: never read, read a while ago, or failed and waited. */
export function vendorDue(vendor: Pick<StoreVendor, 'readAt' | 'error'>, now: Date): boolean {
  if (!vendor.readAt) return true
  return now.getTime() - vendor.readAt.getTime() >= (vendor.error ? RETRY_MS : READ_MS)
}

/** The app a sales row is about: its own Apple id, or its SKU for an in-app purchase. */
export function appOfSale(row: StoreRow, apps: Pick<StoreAppRow, 'id' | 'sku'>[]): string {
  const parent = row.dims['Parent Identifier'] ?? ''
  const id = row.dims['Apple Identifier'] ?? ''
  return (parent ? apps.find((a) => a.sku === parent) : apps.find((a) => a.id === id))?.id ?? ''
}

const hashOf = (rows: StoreRow[]) =>
  rows.length === 0 ? '' : createHash('sha256').update(JSON.stringify(rows)).digest('hex')

export function createStoreSales(deps: StoreSalesDeps) {
  const now = deps.now ?? (() => new Date())
  const ctx = () => ({ fetch: deps.fetch ?? fetch, signal: AbortSignal.timeout(60_000) })
  const platformOf = deps.platform ?? storePlatform
  /** RevenueCat's apps by connection, kept an hour. */
  const counted = new Map<string, { at: number; secrets: string; apps: GatewayProduct[] }>()
  /** What each app's payments were last made from; empty after a restart, so all are checked once. */
  const made = new Map<string, string>()

  /** Reads one vendor number's missing and recent days. */
  async function readVendor(
    row: ConnectionRow,
    platform: StorePlatform,
    vendor: StoreVendor,
    apps: StoreAppRow[],
  ) {
    const at = now()
    const key = vendorKey(vendor.number)
    const config = storeConfig(row, deps.secret)
    const hashes = await storeDayHashes(deps.db, row.id, key, SALES_REPORT)
    const days = daysToRead(at, new Set(hashes.keys()))
    let answered = 0
    let error: string | null = null
    for (let i = 0; i < days.length; i += AT_ONCE) {
      const read = await Promise.allSettled(
        days.slice(i, i + AT_ONCE).map(async (day) => ({
          day,
          rows: await platform.salesDay(config, ctx(), vendor.number, day),
        })),
      )
      const news = new Map<string, string>()
      for (const result of read) {
        if (result.status === 'rejected') {
          error = (result.reason as Error).message.slice(0, 500)
          continue
        }
        answered++
        const { day, rows } = result.value
        const recent = day >= dayAgo(at, RECENT_DAYS)
        // Not made yet: ask again next time. A day long gone will not come.
        if (rows === null && recent) continue
        const hash = hashOf(rows ?? [])
        const before = hashes.get(day)
        // "No sales" for a day that had some is Apple forgetting, not news.
        if (hash === before || (hash === '' && before)) continue
        if (rows && rows.length > 0) {
          const kept = rows.map((r, n) =>
            storeRows(
              {
                orgId: row.org_id,
                connectionId: row.id,
                appId: appOfSale(r, apps),
                report: SALES_REPORT,
                category: 'SALES',
                // The vendor and the day first: the newest reading of each pair is the one that counts.
                instance: `${vendor.number}:${day}:${at.toISOString()}`,
                processingDate: at.toISOString().slice(0, 10),
                at,
              },
              // The day asked for, whatever the row says.
              [{ ...r, date: day }],
              n,
            ),
          )
          await insertStoreRows(deps.clickhouse, kept.flat())
        }
        news.set(day, hash)
      }
      await saveStoreDayHashes(deps.db, row.id, key, SALES_REPORT, news)
      // Nothing answered: Apple refuses or is down, so the rest waits for the next time.
      if (read.every((r) => r.status === 'rejected')) break
    }
    // Days that fail while others answer are asked again next time, quietly.
    const failed = error !== null && answered === 0
    if (error)
      deps.log.warn({ connection: row.id, vendor: vendor.number, err: error }, 'store sales failed')
    await markStoreVendor(deps.db, row.id, vendor.number, {
      readAt: at,
      error: failed ? error : null,
    })
  }

  /**
   * The bundle ids an organization's RevenueCat accounts already bring to
   * Money. `sure` is false when one did not answer and nothing is known of it.
   */
  async function countedByRevenueCat(connections: ConnectionRow[]) {
    const bundles = new Set<string>()
    let sure = true
    const mine = connections.filter((c) => c.integration === 'revenuecat')
    if (mine.length === 0) return { bundles, sure }
    const links = await listConnectionProjects(deps.db, (mine[0] as ConnectionRow).org_id)
    for (const c of mine) {
      const rules = links.filter((l) => l.connectionId === c.id).map((l) => l.rule)
      // No product takes its payments: nothing of it is counted.
      if (rules.length === 0) continue
      const known = counted.get(c.id)
      if (!known || known.secrets !== c.secrets || now().getTime() - known.at >= APPS_MS) {
        try {
          const apps = await moneyGateway('revenuecat')?.apps?.(
            connectionConfig(c, deps.secret),
            ctx(),
          )
          counted.set(c.id, { at: now().getTime(), secrets: c.secrets, apps: apps ?? [] })
        } catch (err) {
          deps.log.warn({ connection: c.id, err: (err as Error).message }, 'revenuecat apps failed')
        }
      }
      const apps = counted.get(c.id)?.apps
      if (!apps) {
        sure = false
        continue
      }
      for (const app of apps)
        if (app.appleBundleId && rules.some((r) => r.mode !== 'apps' || r.values.includes(app.id)))
          bundles.add(app.appleBundleId)
    }
    return { bundles, sure }
  }

  /** Makes the payments of an account's apps again, those with something new. */
  async function payments(row: ConnectionRow, apps: StoreAppRow[], elsewhere: ReadonlySet<string>) {
    const at = now()
    const vendors = (await listStoreVendors(deps.db, row.id)).map((v) => v.number)
    const read = await Promise.all(
      vendors.map((v) => storeDayHashes(deps.db, row.id, vendorKey(v), SALES_REPORT)),
    )
    const sold = createHash('sha256')
      .update(JSON.stringify([vendors, read.map((days) => [...days].sort())]))
      .digest('hex')
    const selling = new Map<string, string[]>()
    let changed = false
    for (const app of apps) {
      const projectId = elsewhere.has(app.id) ? null : app.projectId
      const purchases = await lastStoreImport(deps.db, row.id, app.id, PURCHASES_REPORT)
      const from = JSON.stringify([projectId, app.iapBy, app.sku, sold, purchases])
      const key = `${row.id}:${app.id}`
      const [before, count] = (made.get(key) ?? '\n0').split('\n')
      let payments = Number(count)
      if (before !== from) {
        payments = await reconcileStoreSales(
          deps.db,
          deps.clickhouse,
          { orgId: row.org_id, connectionId: row.id },
          { ...app, projectId },
          new Map(vendors.map((v, i) => [v, new Set(read[i]?.keys())])),
          at,
        )
        made.set(key, `${from}\n${payments}`)
        changed = true
      }
      if (projectId && payments > 0)
        selling.set(projectId, [...(selling.get(projectId) ?? []), app.id])
    }
    if (!changed) return
    await linkStoreSales(
      deps.db,
      { orgId: row.org_id, connectionId: row.id },
      selling,
      new Set(apps.flatMap((a) => (a.projectId && !elsewhere.has(a.id) ? [a.projectId] : []))),
    )
  }

  return {
    async sync() {
      const connections = await listAllConnections(deps.db)
      const stores = connections.filter((c) => c.integration === APP_STORE_GATEWAY)
      /** Apps already counted by an earlier account of the same organization. */
      const taken = new Map<string, Set<string>>()
      const reads = await Promise.all(
        stores.map(async (row) => ({
          row,
          vendors: await listStoreVendors(deps.db, row.id),
          apps: await listConnectionApps(deps.db, row.id),
        })),
      )
      // Two accounts can list the same app: the one with a vendor number counts it, then the oldest.
      reads.sort((a, b) => Number(b.vendors.length > 0) - Number(a.vendors.length > 0))
      for (const { row, vendors, apps } of reads) {
        const platform = platformOf(row.integration)
        if (!platform) continue
        try {
          for (const vendor of vendors)
            if (vendorDue(vendor, now())) await readVendor(row, platform, vendor, apps)
          const { bundles, sure } = await countedByRevenueCat(
            connections.filter((c) => c.org_id === row.org_id),
          )
          for (const app of apps) {
            const by = bundles.has(app.bundleId) ? 'revenuecat' : sure ? 'apple' : app.iapBy
            if (by === app.iapBy) continue
            await setStoreAppIapBy(deps.db, row.id, app.id, by)
            app.iapBy = by
          }
          const others = taken.get(row.org_id) ?? new Set<string>()
          await payments(row, apps, new Set(others))
          for (const app of apps) if (app.projectId) others.add(app.id)
          taken.set(row.org_id, others)
        } catch (err) {
          deps.log.warn(
            { connection: row.id, err: (err as Error).message },
            'store sales to money failed',
          )
        }
      }
    },
  }
}

export async function registerStoreSalesJobs(
  boss: PgBoss,
  sales: ReturnType<typeof createStoreSales>,
) {
  await boss.createQueue(STORE_SALES_QUEUE, { policy: 'exclusive', expireInSeconds: 3600 })
  // Often, so a vendor number or a product picked in the panel shows in minutes; Apple is asked every 3 hours.
  await boss.schedule(STORE_SALES_QUEUE, '*/5 * * * *')
  await boss.work(STORE_SALES_QUEUE, async () => {
    await sales.sync()
  })
}
