import type { Readable } from 'node:stream'
import { decryptSecret, type Logger } from '@octadash/core'
import {
  type BackfillScope,
  backfillGroups,
  backfillPending,
  type Db,
  dueExportDestinations,
  type ExportDestination,
  type ExportKind,
  exportBackfill,
  exportIncidentKey,
  exportIntervalDue,
  exportWritten,
  finishBackfillRun,
  finishExportRun,
  getExportDestination,
  listProjects,
  openIncident,
  resolveIncident,
  saveBackfillPosition,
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

type Products = { id: string; slug: string }[]

export interface ExportDeps {
  db: Db
  read: {
    groups: (scope: WrittenScope, limit: number) => Promise<WrittenGroup[]>
    rows: (
      scope: WrittenScope & { products: Products; format: 'ndjson' | 'csv' },
    ) => Promise<Readable>
    backfillGroups: (scope: BackfillScope, limit: number) => Promise<WrittenGroup[]>
    backfillRows: (
      scope: BackfillScope & { upto: string; products: Products; format: 'ndjson' | 'csv' },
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
    backfillGroups: (scope, limit) => backfillGroups(client, scope, limit),
    backfillRows: (scope) => exportBackfill(client, scope),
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
    products: Products,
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

  /** Sends the past of one kind, step by step; returns false when the budget ran out. */
  async function backfillKind(
    destination: ExportDestination,
    sender: ExportSender,
    kind: ExportKind,
    products: Products,
    deadline: number,
  ): Promise<boolean> {
    const backfill = destination.backfill
    const state = backfill?.kinds[kind]
    if (!backfill || !state || state.done) return true
    const limit = EXPORT_LIMITS[destination.type]
    let after = state.after
    while (now().getTime() < deadline) {
      const scope: BackfillScope = {
        orgId: destination.orgId,
        kind,
        projectIds: destination.projectIds,
        from: backfill.from,
        after,
        cap: state.cap,
      }
      const groups = await deps.read.backfillGroups(scope, GROUPS_PER_STEP)
      if (groups.length === 0) {
        await saveBackfillPosition(deps.db, destination.id, kind, after, 0, true, now())
        return true
      }
      const step = stepEnd(groups, limit.rows)
      const stream = await deps.read.backfillRows({
        ...scope,
        upto: step.upto,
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
            backfill: true,
          })
          part += 1
          sent += rows
        }
      } finally {
        stream.destroy()
      }
      await saveBackfillPosition(deps.db, destination.id, kind, step.upto, sent, false, now())
      after = step.upto
    }
    return false
  }

  /**
   * The signal of a destination that cannot deliver: open while its last run
   * or its backfill failed, on its first chosen product (or the
   * organization's first), closed at the next delivery.
   */
  async function judge(destinationId: string, orgId: string, products: Products, at: Date) {
    const key = exportIncidentKey(destinationId)
    const current = await getExportDestination(deps.db, orgId, destinationId)
    const error = current?.lastError ?? current?.backfill?.error ?? null
    if (!current || !error) {
      await resolveIncident(deps.db, key, at)
      return
    }
    const projectId =
      current.projectIds?.find((id) => products.some((p) => p.id === id)) ?? products[0]?.id
    if (!projectId) return
    const since = [current.failingSince?.toISOString(), current.backfill?.failingSince]
      .filter((t): t is string => Boolean(t))
      .sort()[0]
    await openIncident(deps.db, {
      orgId,
      projectId,
      kind: 'export_failing',
      dedupeKey: key,
      data: {
        destinationId,
        name: current.name,
        type: current.type,
        error,
        backfill: !current.lastError,
        since: since ?? at.toISOString(),
      },
      at,
    })
  }

  /**
   * One destination: when its interval came, every kind it sends, each from
   * where it stopped; then, with the time left, its backfill of the past.
   */
  async function runOne(
    destination: ExportDestination & { secrets: Record<string, string> },
    /** False when only its backfill is due, between two runs of its interval. */
    due = true,
  ) {
    const started = now()
    const until = text(new Date(started.getTime() - SETTLE_MS))
    const deadline = started.getTime() + RUN_BUDGET_MS
    let products: Products = []
    let error: string | null = null
    let past: string | null = null
    let sender: ExportSender | null = null
    let scoped: ExportDestination | null = null
    try {
      const config = destinationConfig(destination, deps.secret)
      sender =
        deps.senderFor?.(destination, config) ??
        exportSender(destination.type, config, deps.context)
      products = (await listProjects(deps.db, destination.orgId)).map((p) => ({
        id: p.id,
        slug: p.slug,
      }))
      // A destination for chosen products that were all deleted sends nothing.
      const projectIds = destination.projectIds?.filter((id) => products.some((p) => p.id === id))
      if (projectIds && projectIds.length === 0) return
      scoped = { ...destination, projectIds: projectIds ?? null }
      if (due) {
        for (const kind of destination.kinds) {
          if (!(await sendKind(scoped, sender, kind, products, until, deadline))) break
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      deps.log.warn({ destination: destination.id, err: error }, 'continuous export failed')
    } finally {
      if (due) await finishExportRun(deps.db, destination.id, error, started)
      else if (error) await finishBackfillRun(deps.db, destination.id, error, started)
    }
    // The past waits while the present fails: the same address would refuse both.
    if (!error && sender && scoped && backfillPending(destination)) {
      try {
        for (const kind of destination.kinds) {
          if (!(await backfillKind(scoped, sender, kind, products, deadline))) break
        }
      } catch (err) {
        past = err instanceof Error ? err.message : String(err)
        deps.log.warn({ destination: destination.id, err: past }, 'export backfill failed')
      } finally {
        await finishBackfillRun(deps.db, destination.id, past, now())
      }
    }
    await judge(destination.id, destination.orgId, products, now()).catch((err) =>
      deps.log.warn({ destination: destination.id, err }, 'export signal failed'),
    )
  }

  /** Every destination whose time has come, a few at once. */
  async function run() {
    const due = await dueExportDestinations(deps.db, now())
    let next = 0
    const lane = async () => {
      while (next < due.length) {
        const destination = due[next++]
        if (destination) await runOne(destination, exportIntervalDue(destination, now()))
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
