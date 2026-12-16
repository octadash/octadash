import type { Readable } from 'node:stream'
import { decryptSecret, type Logger } from '@octadash/core'
import {
  type Db,
  dueExportDestinations,
  type ExportDestination,
  type ExportKind,
  exportWritten,
  finishExportRun,
  listProjects,
  saveExportPosition,
  type WrittenGroup,
  type WrittenScope,
  writtenGroups,
} from '@octadash/db'
import {
  bodies,
  EXPORT_LIMITS,
  type ExportContext,
  type ExportSender,
  exportSender,
} from '@octadash/integrations'
import type { PgBoss } from 'pg-boss'

export const EXPORT_QUEUE = 'export-run'

/**
 * Rows written less than this long ago wait for the next run. An insert
 * stamps its rows before ClickHouse makes them visible, so a run reading up
 * to the last millisecond could pass over a slow insert and never see it.
 */
export const SETTLE_MS = 2 * 60_000
/** Destinations sent at once; the others wait their turn in the same run. */
const PARALLEL = 4
/** A run stops a destination after this long and goes on from there next time. */
const RUN_BUDGET_MS = 4 * 60_000
/** Inserts read per step; a step is then cut down to a batch. */
const GROUPS_PER_STEP = 10_000

const text = (date: Date) => date.toISOString().replace('T', ' ').replace('Z', '')

/**
 * How far one step goes: whole inserts, oldest first, until the batch is
 * full. The first insert always goes, even when it alone is bigger: the
 * sender cuts it into several bodies, so a position is never inside an insert.
 */
export function stepEnd(groups: WrittenGroup[], rows: number): { upto: string; rows: number } {
  let total = 0
  let upto = ''
  for (const group of groups) {
    if (upto && total + group.rows > rows) break
    total += group.rows
    upto = group.at
  }
  return { upto, rows: total }
}

export interface ExportDeps {
  db: Db
  read: {
    groups: (scope: WrittenScope, limit: number) => Promise<WrittenGroup[]>
    rows: (
      scope: WrittenScope & { products: { id: string; slug: string }[]; format: 'ndjson' | 'csv' },
    ) => Promise<Readable>
  }
  secret: string
  log: Logger
  context: ExportContext
  now?: () => Date
  /** For tests: the sender of a destination. */
  senderFor?: (destination: ExportDestination, config: Record<string, unknown>) => ExportSender
}

export function clickhouseReader(client: Parameters<typeof writtenGroups>[0]): ExportDeps['read'] {
  return {
    groups: (scope, limit) => writtenGroups(client, scope, limit),
    rows: (scope) => exportWritten(client, scope),
  }
}

/** The config with its secrets decrypted, for the sender only. */
export function destinationConfig(
  destination: { config: Record<string, unknown>; secrets: Record<string, string> },
  secret: string,
): Record<string, unknown> {
  const config: Record<string, unknown> = { ...destination.config }
  for (const [key, value] of Object.entries(destination.secrets)) {
    config[key] = decryptSecret(value, secret)
  }
  return config
}

export function createExports(deps: ExportDeps) {
  const now = deps.now ?? (() => new Date())

  /** Sends one kind from its position up to `until`; returns false when the budget ran out. */
  async function sendKind(
    destination: ExportDestination,
    sender: ExportSender,
    kind: ExportKind,
    products: { id: string; slug: string }[],
    until: string,
    deadline: number,
  ): Promise<boolean> {
    const limit = EXPORT_LIMITS[destination.type]
    let after = destination.positions[kind] ?? text(destination.createdAt)
    while (now().getTime() < deadline) {
      const scope: WrittenScope = {
        orgId: destination.orgId,
        kind,
        projectIds: destination.projectIds,
        after,
        until,
      }
      const groups = await deps.read.groups(scope, GROUPS_PER_STEP)
      if (groups.length === 0) return true
      const step = stepEnd(groups, limit.rows)
      const stream = await deps.read.rows({
        ...scope,
        until: step.upto,
        products,
        format: destination.format,
      })
      let part = 0
      let sent = 0
      try {
        for await (const { body, rows } of bodies(stream, destination.format, limit)) {
          await sender.send({
            destinationId: destination.id,
            kind,
            format: destination.format,
            after,
            upto: step.upto,
            part,
            rows,
            body,
          })
          part += 1
          sent += rows
        }
      } finally {
        stream.destroy()
      }
      await saveExportPosition(deps.db, destination.id, kind, step.upto, sent, now())
      after = step.upto
      if (groups.length < GROUPS_PER_STEP && step.upto === groups.at(-1)?.at) return true
    }
    return false
  }

  /** One destination: every kind it sends, each from where it stopped. */
  async function runOne(destination: ExportDestination & { secrets: Record<string, string> }) {
    const started = now()
    const until = text(new Date(started.getTime() - SETTLE_MS))
    const deadline = started.getTime() + RUN_BUDGET_MS
    let error: string | null = null
    try {
      const config = destinationConfig(destination, deps.secret)
      const sender =
        deps.senderFor?.(destination, config) ??
        exportSender(destination.type, config, deps.context)
      const products = (await listProjects(deps.db, destination.orgId)).map((p) => ({
        id: p.id,
        slug: p.slug,
      }))
      // A destination for chosen products that were all deleted sends nothing.
      const projectIds = destination.projectIds?.filter((id) => products.some((p) => p.id === id))
      if (projectIds && projectIds.length === 0) return
      const scoped = { ...destination, projectIds: projectIds ?? null }
      for (const kind of destination.kinds) {
        if (!(await sendKind(scoped, sender, kind, products, until, deadline))) break
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      deps.log.warn({ destination: destination.id, err: error }, 'continuous export failed')
    } finally {
      await finishExportRun(deps.db, destination.id, error, started)
    }
  }

  /** Every destination whose time has come, a few at once. */
  async function run() {
    const due = await dueExportDestinations(deps.db, now())
    let next = 0
    const lane = async () => {
      while (next < due.length) {
        const destination = due[next++]
        if (destination) await runOne(destination)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, due.length) }, lane))
  }

  return { run, runOne }
}

export async function registerExportJobs(boss: PgBoss, exports: ReturnType<typeof createExports>) {
  await boss.createQueue(EXPORT_QUEUE, { policy: 'exclusive', expireInSeconds: 900 })
  await boss.schedule(EXPORT_QUEUE, '*/5 * * * *')
  await boss.work(EXPORT_QUEUE, async () => {
    await exports.run()
  })
}
