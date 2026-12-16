import {
  deleteImportedTraffic,
  deleteTrafficImport,
  firstPageviewDay,
  getOrganizationSettings,
  type ImportProblem,
  insertImportedTraffic,
  listTrafficImports,
  parsePlausible,
  saveTrafficImport,
  type TrafficImport,
} from '@octadash/db'
import { unzipSync } from 'fflate'
import { services } from './context'

/** The biggest file (CSV or zip) an import takes. */
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024

export type ImportOutcome =
  | { ok: true; import: TrafficImport; skippedDays: number }
  | {
      ok: false
      problem:
        | ImportProblem
        | { kind: 'empty' }
        | { kind: 'too_big' }
        | { kind: 'measured'; since: string }
        | { kind: 'overlap'; firstDay: string; lastDay: string }
    }

/** The CSV files of an upload: a Plausible export zip, or the CSV files themselves. */
export function filesOf(uploads: { name: string; bytes: Uint8Array }[]) {
  const files: { name: string; text: string }[] = []
  const decoder = new TextDecoder()
  for (const upload of uploads) {
    if (upload.name.toLowerCase().endsWith('.zip')) {
      const entries = unzipSync(upload.bytes, {
        filter: (file) =>
          file.name.toLowerCase().endsWith('.csv') && !file.name.startsWith('__MACOSX'),
      })
      for (const [name, bytes] of Object.entries(entries)) {
        files.push({ name, text: decoder.decode(bytes) })
      }
    } else files.push({ name: upload.name, text: decoder.decode(upload.bytes) })
  }
  return files
}

/**
 * Brings a Plausible export into one product's Traffic. Days from the
 * product's first own page view on are left out (both tools ran then), and
 * days another import already brought are refused, so nothing counts twice.
 */
export async function importPlausible(input: {
  orgId: string
  projectId: string
  fileName: string
  files: { name: string; text: string }[]
  by: string
}): Promise<ImportOutcome> {
  if (input.files.length === 0) return { ok: false, problem: { kind: 'empty' } }
  const parsed = parsePlausible(input.files)
  if ('kind' in parsed) return { ok: false, problem: parsed }
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, input.orgId)
  const since = await firstPageviewDay(clickhouse, input.orgId, input.projectId, settings.timeZone)
  const rows = since ? parsed.rows.filter((r) => r.day < since) : parsed.rows
  const totals = rows.filter((r) => r.kind === 'total')
  if (totals.length === 0) {
    return since
      ? { ok: false, problem: { kind: 'measured', since } }
      : { ok: false, problem: { kind: 'empty' } }
  }
  const days = totals.map((r) => r.day).sort()
  const firstDay = days[0] as string
  const lastDay = days[days.length - 1] as string
  const existing = await listTrafficImports(db, input.orgId, [input.projectId])
  const clash = existing.find((i) => i.firstDay <= lastDay && i.lastDay >= firstDay)
  if (clash) {
    return {
      ok: false,
      problem: { kind: 'overlap', firstDay: clash.firstDay, lastDay: clash.lastDay },
    }
  }
  const record = {
    orgId: input.orgId,
    projectId: input.projectId,
    tool: 'plausible' as const,
    fileName: input.fileName,
    firstDay,
    lastDay,
    pageviews: totals.reduce((n, r) => n + r.pageviews, 0),
    visitors: totals.reduce((n, r) => n + r.visitors, 0),
    createdBy: input.by,
  }
  const id = await saveTrafficImport(db, record)
  try {
    await insertImportedTraffic(
      clickhouse,
      { orgId: input.orgId, projectId: input.projectId, importId: id },
      rows,
    )
  } catch (err) {
    await deleteTrafficImport(db, input.orgId, id)
    throw err
  }
  const allDays = new Set(parsed.rows.filter((r) => r.kind === 'total').map((r) => r.day))
  return {
    ok: true,
    import: { ...record, id, createdAt: new Date() },
    skippedDays: allDays.size - totals.length,
  }
}

/** Deletes an import and its numbers. */
export async function removeImport(orgId: string, item: TrafficImport) {
  const { db, clickhouse } = services()
  await deleteImportedTraffic(clickhouse, orgId, item.id)
  await deleteTrafficImport(db, orgId, item.id)
}
