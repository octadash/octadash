import {
  deleteImportedTraffic,
  deleteTrafficImport,
  firstPageviewDay,
  GA_REPORTS,
  type GaReportKind,
  type GaRow,
  gaRows,
  getOrganizationSettings,
  type ImportedTrafficRow,
  type ImportProblem,
  type ImportTool,
  insertImportedTraffic,
  listTrafficImports,
  parsePlausible,
  parseUmami,
  saveTrafficImport,
  type TrafficImport,
} from '@octadash/db'
import { runGaReport, StoreApiError } from '@octadash/integrations'
import { gunzipSync, unzipSync } from 'fflate'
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
        | { kind: 'google'; message: string }
    }

/** Upper bound of what an export may hold once unpacked. */
const MAX_UNPACKED_BYTES = 500 * 1024 * 1024

function gunzip(bytes: Uint8Array): Uint8Array {
  const out = gunzipSync(bytes)
  if (out.byteLength > MAX_UNPACKED_BYTES) throw new Error('too big')
  return out
}

/**
 * The CSV files of an upload: an export zip, gzip-compressed CSV files (as
 * Umami Cloud sends them), or the CSV files themselves.
 */
export function filesOf(uploads: { name: string; bytes: Uint8Array }[]) {
  const files: { name: string; text: string }[] = []
  const decoder = new TextDecoder()
  const add = (name: string, bytes: Uint8Array) => {
    if (name.toLowerCase().endsWith('.gz'))
      files.push({ name: name.slice(0, -3), text: decoder.decode(gunzip(bytes)) })
    else files.push({ name, text: decoder.decode(bytes) })
  }
  for (const upload of uploads) {
    if (upload.name.toLowerCase().endsWith('.zip')) {
      const entries = unzipSync(upload.bytes, {
        filter: (file) =>
          /\.csv(\.gz)?$/i.test(file.name) &&
          !file.name.startsWith('__MACOSX') &&
          file.originalSize <= MAX_UNPACKED_BYTES,
      })
      for (const [name, bytes] of Object.entries(entries)) add(name, bytes)
    } else add(upload.name, upload.bytes)
  }
  return files
}

interface ImportInput {
  orgId: string
  projectId: string
  fileName: string
  by: string
}

/**
 * Brings a Plausible export into one product's Traffic. Days from the
 * product's first own page view on are left out (both tools ran then), and
 * days another import already brought are refused, so nothing counts twice.
 */
export async function importPlausible(
  input: ImportInput & { files: { name: string; text: string }[] },
): Promise<ImportOutcome> {
  if (input.files.length === 0) return { ok: false, problem: { kind: 'empty' } }
  const parsed = parsePlausible(input.files)
  if ('kind' in parsed) return { ok: false, problem: parsed }
  return bring(input, 'plausible', parsed.rows)
}

/** Brings Umami's raw events into one product's Traffic, as importPlausible. */
export async function importUmami(
  input: ImportInput & { files: { name: string; text: string }[] },
): Promise<ImportOutcome> {
  if (input.files.length === 0) return { ok: false, problem: { kind: 'empty' } }
  const settings = await getOrganizationSettings(services().db, input.orgId)
  const parsed = parseUmami(input.files, settings.timeZone)
  if ('kind' in parsed) return { ok: false, problem: parsed }
  return bring(input, 'umami', parsed.rows)
}

/**
 * Reads a Google Analytics 4 property's history through the Data API, as the
 * service account whose key the person gave (used for this import only, not
 * kept), from `since` (or GA4's first day) to the day before this product's
 * first own page view (or yesterday).
 */
export async function importGoogleAnalytics(
  input: Omit<ImportInput, 'fileName'> & {
    propertyId: string
    serviceAccount: string
    since?: string
  },
): Promise<ImportOutcome> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, input.orgId)
  const measured = await firstPageviewDay(
    clickhouse,
    input.orgId,
    input.projectId,
    settings.timeZone,
  )
  const endDate = measured ? dayBefore(measured) : 'yesterday'
  const startDate =
    input.since && /^\d{4}-\d{2}-\d{2}$/.test(input.since) ? input.since : '2015-08-14'
  if (measured && startDate >= measured) {
    return { ok: false, problem: { kind: 'measured', since: measured } }
  }
  const reports: Partial<Record<GaReportKind, GaRow[]>> = {}
  try {
    for (const [kind, spec] of Object.entries(GA_REPORTS) as [
      GaReportKind,
      (typeof GA_REPORTS)[GaReportKind],
    ][]) {
      reports[kind] = await runGaReport(
        input.serviceAccount,
        input.propertyId,
        { ...spec, startDate, endDate },
        { fetch },
      )
    }
  } catch (err) {
    if (err instanceof StoreApiError) {
      return { ok: false, problem: { kind: 'google', message: err.message } }
    }
    throw err
  }
  return bring(
    { ...input, fileName: `properties/${input.propertyId}` },
    'google-analytics',
    gaRows(reports),
  )
}

function dayBefore(day: string): string {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

async function bring(
  input: ImportInput,
  tool: ImportTool,
  parsedRows: ImportedTrafficRow[],
): Promise<ImportOutcome> {
  const { db, clickhouse } = services()
  const settings = await getOrganizationSettings(db, input.orgId)
  const since = await firstPageviewDay(clickhouse, input.orgId, input.projectId, settings.timeZone)
  const rows = since ? parsedRows.filter((r) => r.day < since) : parsedRows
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
    tool,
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
  const allDays = new Set(parsedRows.filter((r) => r.kind === 'total').map((r) => r.day))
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
