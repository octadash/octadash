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
  saveStoreDayHashes,
  storeDayHashes,
} from '@octadash/db'
import {
  SEARCH_REPORTS,
  type SearchConsole,
  type SearchConsoleConfig,
  type SearchReport,
  type StoreRow,
  searchConsole,
  siteName,
} from '@octadash/integrations'
import type { PgBoss } from 'pg-boss'
import { rowsByDay } from './play'
import { storeRows } from './stores'

export const SEARCH_QUEUES = {
  /** Every three hours: the sites of each Search Console account and the days Google finalized since. */
  sync: 'search-console-sync',
} as const

/** Search Console keeps 16 months; the first read brings them all, by day. */
const HISTORY_DAYS = 486
/** Days read again each run: a day becomes final two or three days later. */
const RECENT_DAYS = 10
/** Days split by query, page, country and device per site and run, newest first. */
const SPLIT_DAYS_PER_RUN = 30
const SPLITS = ['queries', 'pages', 'countries', 'devices'] as const satisfies Exclude<
  SearchReport,
  'days'
>[]

export interface SearchConsoleDeps {
  db: Db
  clickhouse: Pick<ClickHouseClient, 'insert'>
  secret: string
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
  platform?: SearchConsole
  keep?: (rows: StoreRowInput[]) => Promise<void>
}

export function searchConsoleConfig(row: { secrets: string }, secret: string): SearchConsoleConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  return {
    serviceAccount: stored.serviceAccount ? decryptSecret(stored.serviceAccount, secret) : '',
  }
}

/** A day in Search Console's own time zone (Pacific), as "2026-12-16". */
export function pacificDay(at: Date, minusDays = 0): string {
  const shifted = new Date(at.getTime() - minusDays * 86_400_000)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(shifted)
}

export function createSearchConsole(deps: SearchConsoleDeps) {
  const now = deps.now ?? (() => new Date())
  const ctx = { fetch: deps.fetch ?? fetch }
  const platform = deps.platform ?? searchConsole
  const keep = deps.keep ?? ((rows) => insertStoreRows(deps.clickhouse as ClickHouseClient, rows))

  /** Keeps the days whose rows changed since last kept; returns how many rows went in. */
  async function keepChanged(
    row: ConnectionRow,
    siteUrl: string,
    report: string,
    at: Date,
    rows: StoreRow[],
  ) {
    if (rows.length === 0) return 0
    const known = await storeDayHashes(deps.db, row.id, siteUrl, report)
    const changed = new Map<string, string>()
    const kept: StoreRow[] = []
    for (const [day, { rows: list, hash }] of rowsByDay(rows)) {
      if (known.get(day) === hash) continue
      changed.set(day, hash)
      kept.push(...list)
    }
    if (kept.length === 0) return 0
    const day = pacificDay(at)
    await keep(
      storeRows(
        {
          orgId: row.org_id,
          connectionId: row.id,
          appId: siteUrl,
          report,
          category: 'SEARCH_CONSOLE',
          instance: `sc-${day}`,
          processingDate: day,
          at,
        },
        kept,
      ),
    )
    await saveStoreDayHashes(deps.db, row.id, siteUrl, report, changed)
    return kept.length
  }

  async function readSite(row: ConnectionRow, config: SearchConsoleConfig, site: StoreAppRow) {
    const at = now()
    const to = pacificDay(at)
    const from = pacificDay(at, site.dataThrough ? RECENT_DAYS : HISTORY_DAYS)
    const days = await platform.days(config, ctx, site.id, from, to)
    await keepChanged(row, site.id, SEARCH_REPORTS.days.report, at, days)
    let through = site.dataThrough
    for (const d of days) if (!through || d.date > through) through = d.date
    // Splits only for days Google has numbers for, newest first, a month per run.
    const known = through ? await storeDayHashes(deps.db, row.id, site.id, 'search_days') : null
    const withData = [...new Set([...(known?.keys() ?? []), ...days.map((d) => d.date)])]
      .sort()
      .reverse()
    const done = await importedInstances(deps.db, row.id, site.id)
    let error: string | null = null
    for (const split of SPLITS) {
      const report = SEARCH_REPORTS[split].report
      let read = 0
      for (const day of withData) {
        if (read >= SPLIT_DAYS_PER_RUN) break
        const instanceId = `sc:${report}:${day}`
        if (done.has(instanceId)) continue
        read++
        try {
          const rows = await platform.split(config, ctx, site.id, day, split)
          const kept = await keepChanged(row, site.id, report, at, rows)
          await recordStoreImport(deps.db, {
            connectionId: row.id,
            appId: site.id,
            instanceId,
            report,
            processingDate: pacificDay(at),
            rows: kept,
          })
        } catch (err) {
          error ??= (err as Error).message.slice(0, 500)
          break
        }
      }
    }
    await markStoreRequests(deps.db, row.id, site.id, { error })
    await markStoreImported(deps.db, row.id, site.id, through, at)
  }

  async function readConnection(row: ConnectionRow) {
    const at = now()
    try {
      const config = searchConsoleConfig(row, deps.secret)
      const sites = await platform.sites(config, ctx)
      await saveStoreApps(
        deps.db,
        row.org_id,
        row.id,
        sites.map((s) => ({ id: s.siteUrl, name: siteName(s.siteUrl), bundleId: '', sku: '' })),
        at,
      )
      const known = await listConnectionApps(deps.db, row.id)
      for (const site of known.filter((a) => a.projectId && !a.goneAt)) {
        try {
          await readSite(row, config, site)
        } catch (err) {
          const message = (err as Error).message.slice(0, 500)
          deps.log.warn({ connection: row.id, site: site.id, err: message }, 'search read failed')
          await markStoreRequests(deps.db, row.id, site.id, { error: message })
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
      deps.log.warn({ connection: row.id, err: message }, 'search console read failed')
      await markConnection(deps.db, row.id, { status: 'failing', lastError: message, syncedAt: at })
    }
  }

  return {
    /** Reads every Search Console account, or only this one. */
    async sync(connectionId?: string) {
      const connections = await listAllConnections(deps.db)
      for (const row of connections) {
        if (connectionId && row.id !== connectionId) continue
        if (row.integration === platform.id) await readConnection(row)
      }
    },
  }
}

export async function registerSearchConsoleJobs(
  boss: PgBoss,
  search: ReturnType<typeof createSearchConsole>,
) {
  await boss.createQueue(SEARCH_QUEUES.sync, { policy: 'exclusive', expireInSeconds: 3600 })
  await boss.schedule(SEARCH_QUEUES.sync, '17 */3 * * *')
  await boss.work(SEARCH_QUEUES.sync, async () => {
    await search.sync()
  })
}
