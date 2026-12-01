import { createHash } from 'node:crypto'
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
  setConnectionNotice,
  storeDayHashes,
} from '@octadash/db'
import {
  accountApps,
  type GooglePlay,
  googlePlay,
  ISSUES_REPORT,
  type PlayApp,
  type PlayConfig,
  type PlayFile,
  type StoreRow,
  VITALS,
  type VitalsSet,
} from '@octadash/integrations'
import type { PgBoss } from 'pg-boss'
import { storeRows } from './stores'

export const PLAY_QUEUES = {
  /** Every three hours: the apps of each Google Play account, the bucket files Google rewrote since, and the vitals once a day. */
  sync: 'play-sync',
} as const

/** Files downloaded per app in one run, so years of history come over a few runs. */
const FILES_PER_RUN = 300
/** Vitals days read each day: Google revises the last days, and a month covers any gap. */
const VITALS_DAYS = 30

export interface PlayDeps {
  db: Db
  clickhouse: Pick<ClickHouseClient, 'insert'>
  secret: string
  log: Logger
  fetch?: typeof fetch
  now?: () => Date
  platform?: GooglePlay
  /** Rows are kept here; the default writes them to ClickHouse. */
  keep?: (rows: StoreRowInput[]) => Promise<void>
}

export function playConfig(row: { secrets: string }, secret: string): PlayConfig {
  const stored = JSON.parse(row.secrets) as Record<string, string>
  const open = (key: string) => (stored[key] ? decryptSecret(stored[key], secret) : '')
  let packages: string[] = []
  try {
    const parsed = JSON.parse(open('packages') || '[]') as unknown
    if (Array.isArray(parsed)) packages = parsed.filter((p): p is string => typeof p === 'string')
  } catch {
    packages = []
  }
  return { serviceAccount: open('serviceAccount'), bucket: open('bucket'), packages }
}

/** Each day's rows with the hash of what they hold, in the order they came. */
export function rowsByDay(rows: StoreRow[]): Map<string, { rows: StoreRow[]; hash: string }> {
  const days = new Map<string, StoreRow[]>()
  for (const r of rows) {
    const list = days.get(r.date)
    if (list) list.push(r)
    else days.set(r.date, [r])
  }
  return new Map(
    [...days].map(([day, list]) => [
      day,
      {
        rows: list,
        hash: createHash('sha256')
          .update(JSON.stringify(list.map((r) => [r.dims, r.metrics])))
          .digest('hex'),
      },
    ]),
  )
}

const today = (d: Date) => d.toISOString().slice(0, 10)

export function createPlay(deps: PlayDeps) {
  const now = deps.now ?? (() => new Date())
  const ctx = { fetch: deps.fetch ?? fetch }
  const platform = deps.platform ?? googlePlay
  const keep = deps.keep ?? ((rows) => insertStoreRows(deps.clickhouse as ClickHouseClient, rows))

  /**
   * Keeps the rows of the days that changed since last kept (each day's hash
   * decides) and returns how many rows were kept.
   */
  async function keepChanged(
    row: ConnectionRow,
    appId: string,
    input: { report: string; category: string; instance: string; processingDate: string; at: Date },
    rows: StoreRow[],
  ): Promise<number> {
    if (rows.length === 0) return 0
    const known = await storeDayHashes(deps.db, row.id, appId, input.report)
    const changed = new Map<string, string>()
    const kept: StoreRow[] = []
    for (const [day, { rows: list, hash }] of rowsByDay(rows)) {
      if (known.get(day) === hash) continue
      changed.set(day, hash)
      kept.push(...list)
    }
    if (kept.length === 0) return 0
    await keep(
      storeRows(
        {
          orgId: row.org_id,
          connectionId: row.id,
          appId,
          report: input.report,
          category: input.category,
          instance: input.instance,
          processingDate: input.processingDate,
          at: input.at,
        },
        kept,
      ),
    )
    await saveStoreDayHashes(deps.db, row.id, appId, input.report, changed)
    return kept.length
  }

  async function readVitals(row: ConnectionRow, config: PlayConfig, app: StoreAppRow, at: Date) {
    const day = today(at)
    const instance = `vitals-${day}`
    let through: string | null = null
    let kept = 0
    for (const set of Object.keys(VITALS) as VitalsSet[]) {
      const read = await platform.vitals(config, ctx, app.id, set, VITALS_DAYS)
      const base = { category: 'PLAY_VITALS', instance, processingDate: day, at }
      kept += await keepChanged(row, app.id, { ...base, report: VITALS[set].report }, read.overall)
      kept += await keepChanged(
        row,
        app.id,
        { ...base, report: `${VITALS[set].report}_version` },
        read.byVersion,
      )
      if (read.through && (!through || read.through > through)) through = read.through
    }
    const issues = await platform.issues(config, ctx, app.id, day)
    kept += await keepChanged(
      row,
      app.id,
      { report: ISSUES_REPORT, category: 'PLAY_VITALS', instance, processingDate: day, at },
      issues,
    )
    await recordStoreImport(deps.db, {
      connectionId: row.id,
      appId: app.id,
      instanceId: `vitals:${day}`,
      report: 'vitals',
      processingDate: day,
      rows: kept,
    })
    return through
  }

  /** Reads the bucket files Google rewrote since, then the vitals once a day. */
  async function readApp(
    row: ConnectionRow,
    config: PlayConfig,
    app: StoreAppRow,
    files: PlayFile[],
    vitalsOff: string | null,
  ) {
    const at = now()
    const done = await importedInstances(deps.db, row.id, app.id)
    let through: string | null = null
    let error: string | null = null
    let downloads = 0
    // The newest month first, so the page fills before the history comes.
    const mine = files
      .filter((f) => f.packageName === app.id && !done.has(`gs:${f.name}#${f.generation}`))
      .sort((a, b) => b.month.localeCompare(a.month) || a.name.localeCompare(b.name))
    for (const file of mine) {
      if (downloads >= FILES_PER_RUN) break
      downloads++
      try {
        const rows = await platform.download(config, ctx, file)
        const kept = await keepChanged(
          row,
          app.id,
          {
            report: file.report,
            category: `PLAY_${file.kind.toUpperCase()}`,
            instance: file.generation,
            processingDate: file.updated || today(at),
            at,
          },
          rows,
        )
        await recordStoreImport(deps.db, {
          connectionId: row.id,
          appId: app.id,
          instanceId: `gs:${file.name}#${file.generation}`,
          report: file.report,
          processingDate: file.updated || today(at),
          rows: kept,
        })
        for (const r of rows) if (!through || r.date > through) through = r.date
      } catch (err) {
        error ??= `${file.name}: ${(err as Error).message}`.slice(0, 500)
        deps.log.warn({ connection: row.id, app: app.id, file: file.name }, 'play file read failed')
      }
    }
    if (vitalsOff) error ??= vitalsOff
    else if (!done.has(`vitals:${today(at)}`)) {
      try {
        const vitalsThrough = await readVitals(row, config, app, at)
        if (vitalsThrough && (!through || vitalsThrough > through)) through = vitalsThrough
      } catch (err) {
        error ??= (err as Error).message.slice(0, 500)
      }
    }
    await markStoreRequests(deps.db, row.id, app.id, { error })
    await markStoreImported(deps.db, row.id, app.id, through, at)
  }

  async function readConnection(row: ConnectionRow) {
    const at = now()
    try {
      const config = playConfig(row, deps.secret)
      let listed: PlayApp[] | null = null
      let vitalsOff: string | null = null
      try {
        listed = await platform.apps(config, ctx)
      } catch (err) {
        vitalsOff = (err as Error).message.slice(0, 500)
      }
      await setConnectionNotice(deps.db, row.id, vitalsOff)
      const files = await platform.files(config, ctx)
      const before = await listConnectionApps(deps.db, row.id)
      await saveStoreApps(
        deps.db,
        row.org_id,
        row.id,
        accountApps(listed, files, config.packages, before),
        at,
      )
      const known = await listConnectionApps(deps.db, row.id)
      for (const app of known.filter((a) => a.projectId && !a.goneAt)) {
        try {
          await readApp(row, config, app, files, vitalsOff)
        } catch (err) {
          const message = (err as Error).message.slice(0, 500)
          deps.log.warn({ connection: row.id, app: app.id, err: message }, 'play app read failed')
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
      deps.log.warn({ connection: row.id, err: message }, 'play read failed')
      await markConnection(deps.db, row.id, { status: 'failing', lastError: message, syncedAt: at })
    }
  }

  return {
    /** Reads every Google Play account, or only this one. */
    async sync(connectionId?: string) {
      const connections = await listAllConnections(deps.db)
      for (const row of connections) {
        if (connectionId && row.id !== connectionId) continue
        if (row.integration === platform.id) await readConnection(row)
      }
    },
  }
}

export async function registerPlayJobs(boss: PgBoss, play: ReturnType<typeof createPlay>) {
  await boss.createQueue(PLAY_QUEUES.sync, { policy: 'exclusive', expireInSeconds: 3600 })
  await boss.schedule(PLAY_QUEUES.sync, '41 */3 * * *')
  await boss.work(PLAY_QUEUES.sync, async () => {
    await play.sync()
  })
}
