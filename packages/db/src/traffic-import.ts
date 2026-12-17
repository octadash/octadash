import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from './client'

/**
 * Traffic history from another tool: Plausible's CSV export (Site settings ›
 * Imports & Exports › Export data), whose files are named
 * `imported_<table>_<first day>_<last day>.csv`; Umami's raw events
 * (traffic-import-umami.ts); Google Analytics 4 reports
 * (traffic-import-ga.ts). Each line becomes one row of
 * `imported_traffic`, by day, as Traffic reads it; the whole line stays in
 * `raw`.
 */

export const IMPORT_TOOLS = ['plausible', 'umami', 'google-analytics'] as const
export type ImportTool = (typeof IMPORT_TOOLS)[number]

/** What one import may bring at most. */
export const MAX_IMPORT_ROWS = 2_000_000

export type ImportedKind =
  | 'total'
  | 'page'
  | 'entry'
  | 'exit'
  | 'source'
  | 'country'
  | 'device'
  | 'browser'
  | 'os'
  | 'event'
  // Kept, not read by Traffic yet (from Umami's raw events): page titles,
  // regions, cities, screens and languages by day.
  | 'title'
  | 'region'
  | 'city'
  | 'screen'
  | 'language'

export interface ImportedTrafficRow {
  /** "2024-03-01", in the time zone the other tool counted in. */
  day: string
  kind: ImportedKind
  value: string
  referrer_host: string
  utm_source: string
  utm_medium: string
  utm_campaign: string
  visitors: number
  pageviews: number
  visits: number
  bounces: number
  /** Seconds of every visit added up. */
  duration: number
  events: number
  raw: string
}

/** Splits CSV text (RFC 4180: quotes, doubled quotes, line breaks inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quoted) {
      if (c === '"') {
        if (body[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && body[i + 1] === '\n') i++
      row.push(field)
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/** The Plausible table a file holds, from its name, or null. */
export function plausibleTable(fileName: string): string | null {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  const match = /^(imported_[a-z_]+?)(_\d{8}_\d{8})?\.csv$/i.exec(base)
  return match?.[1] ? match[1].toLowerCase() : null
}

/** Plausible's names for sources without a referrer, as the site Octadash would have seen. */
const SOURCE_HOSTS: Record<string, string> = {
  google: 'google.com',
  bing: 'bing.com',
  duckduckgo: 'duckduckgo.com',
  yahoo: 'search.yahoo.com',
  yandex: 'yandex.ru',
  ecosia: 'ecosia.org',
  baidu: 'baidu.com',
  brave: 'search.brave.com',
  facebook: 'facebook.com',
  instagram: 'instagram.com',
  twitter: 'x.com',
  x: 'x.com',
  linkedin: 'linkedin.com',
  youtube: 'youtube.com',
  reddit: 'reddit.com',
  tiktok: 'tiktok.com',
  pinterest: 'pinterest.com',
  threads: 'threads.net',
  whatsapp: 'whatsapp.com',
  bluesky: 'bsky.app',
  'hacker news': 'news.ycombinator.com',
  chatgpt: 'chatgpt.com',
  'chatgpt.com': 'chatgpt.com',
  perplexity: 'perplexity.ai',
  claude: 'claude.ai',
  gemini: 'gemini.google.com',
  copilot: 'copilot.microsoft.com',
}

/** Plausible's browser and system names as the Octadash script writes them. */
const BROWSERS: Record<string, string> = {
  'microsoft edge': 'Edge',
  'samsung browser': 'Samsung Internet',
  'yandex browser': 'Yandex',
}
const SYSTEMS: Record<string, string> = {
  mac: 'macOS',
  'gnu/linux': 'Linux',
  'chrome os': 'ChromeOS',
}
const DEVICES: Record<string, string> = {
  desktop: 'desktop',
  laptop: 'desktop',
  mobile: 'mobile',
  tablet: 'tablet',
}

function hostOf(referrer: string): string {
  const value = referrer.trim()
  if (!value) return ''
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    return url.hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** The referring site of a source line: its referrer, else the host its name stands for. */
export function sourceHost(source: string, referrer: string): string {
  const host = hostOf(referrer)
  if (host) return host
  const name = source.trim().toLowerCase()
  if (!name || name === 'direct / none') return ''
  return SOURCE_HOSTS[name] ?? (name.includes('.') ? hostOf(name) : name)
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export type ImportProblem =
  | { kind: 'file'; file: string }
  | { kind: 'columns'; file: string; column: string }
  | { kind: 'line'; file: string; line: number }
  | { kind: 'visitors' }
  | { kind: 'too_many' }

export interface ParsedImport {
  rows: ImportedTrafficRow[]
  /** Files read, by table. */
  tables: string[]
}

/**
 * Reads the CSV files of a Plausible export. Every file must be one of its
 * tables and every line must hold a day and whole numbers; the visitors file
 * (`imported_visitors`) is required, as it carries the totals.
 */
export function parsePlausible(
  files: { name: string; text: string }[],
): ParsedImport | ImportProblem {
  const rows: ImportedTrafficRow[] = []
  const tables: string[] = []
  for (const file of files) {
    const table = plausibleTable(file.name)
    const spec = table ? PLAUSIBLE[table] : undefined
    if (!table || !spec) return { kind: 'file', file: file.name }
    const [header, ...lines] = parseCsv(file.text)
    const columns = (header ?? []).map((c) => c.trim().toLowerCase())
    for (const column of spec.needs) {
      if (!columns.includes(column)) return { kind: 'columns', file: file.name, column }
    }
    for (const [n, line] of lines.entries()) {
      const record = Object.fromEntries(columns.map((c, i) => [c, line[i] ?? '']))
      const day = (record.date ?? '').trim()
      if (!DAY.test(day)) return { kind: 'line', file: file.name, line: n + 2 }
      const numbers: Record<string, number> = {}
      for (const column of NUMBER_COLUMNS) {
        if (!(column in record)) continue
        const raw = record[column]?.trim() ?? ''
        const value = raw === '' ? 0 : Number(raw)
        if (!Number.isFinite(value) || value < 0) {
          return { kind: 'line', file: file.name, line: n + 2 }
        }
        numbers[column] = Math.round(value)
      }
      rows.push({
        day,
        referrer_host: '',
        utm_source: '',
        utm_medium: '',
        utm_campaign: '',
        visitors: numbers.visitors ?? 0,
        pageviews: numbers.pageviews ?? 0,
        visits: numbers.visits ?? 0,
        bounces: numbers.bounces ?? 0,
        duration: numbers.visit_duration ?? 0,
        events: numbers.events ?? 0,
        raw: JSON.stringify(record).slice(0, 4000),
        ...spec.row(record, numbers),
      })
      if (rows.length > MAX_IMPORT_ROWS) return { kind: 'too_many' }
    }
    tables.push(table)
  }
  if (!tables.includes('imported_visitors')) return { kind: 'visitors' }
  return { rows, tables }
}

const NUMBER_COLUMNS = [
  'visitors',
  'pageviews',
  'visits',
  'bounces',
  'visit_duration',
  'events',
  'entrances',
  'exits',
] as const

type Line = Record<string, string>
type Numbers = Record<string, number>
interface TableSpec {
  needs: string[]
  row: (
    line: Line,
    numbers: Numbers,
  ) => Pick<ImportedTrafficRow, 'kind' | 'value'> & Partial<ImportedTrafficRow>
}

const text = (value: string | undefined, max = 1000) => (value ?? '').trim().slice(0, max)

/** Plausible's tables: the columns each needs and the row it makes. */
const PLAUSIBLE: Record<string, TableSpec> = {
  imported_visitors: {
    needs: ['date', 'visitors', 'pageviews'],
    row: () => ({ kind: 'total', value: '' }),
  },
  imported_sources: {
    needs: ['date', 'source', 'visitors'],
    row: (l) => ({
      kind: 'source',
      value: '',
      referrer_host: sourceHost(l.source ?? '', l.referrer ?? ''),
      utm_source: text(l.utm_source, 300),
      utm_medium: text(l.utm_medium, 300),
      utm_campaign: text(l.utm_campaign, 300),
    }),
  },
  imported_pages: {
    needs: ['date', 'page', 'visitors'],
    row: (l) => ({ kind: 'page', value: text(l.page) }),
  },
  imported_entry_pages: {
    needs: ['date', 'entry_page', 'visitors'],
    row: (l, n) => ({ kind: 'entry', value: text(l.entry_page), visits: n.entrances ?? 0 }),
  },
  imported_exit_pages: {
    needs: ['date', 'exit_page', 'visitors'],
    row: (l, n) => ({ kind: 'exit', value: text(l.exit_page), visits: n.exits ?? 0 }),
  },
  imported_locations: {
    needs: ['date', 'country', 'visitors'],
    row: (l) => {
      const country = text(l.country).toUpperCase()
      return { kind: 'country', value: /^[A-Z]{2}$/.test(country) ? country : '' }
    },
  },
  imported_devices: {
    needs: ['date', 'device', 'visitors'],
    row: (l) => ({ kind: 'device', value: DEVICES[text(l.device).toLowerCase()] ?? '' }),
  },
  imported_browsers: {
    needs: ['date', 'browser', 'visitors'],
    row: (l) => {
      const name = text(l.browser, 100)
      return { kind: 'browser', value: BROWSERS[name.toLowerCase()] ?? name }
    },
  },
  imported_operating_systems: {
    needs: ['date', 'operating_system', 'visitors'],
    row: (l) => {
      const name = text(l.operating_system, 100)
      return { kind: 'os', value: SYSTEMS[name.toLowerCase()] ?? name }
    },
  },
  imported_custom_events: {
    needs: ['date', 'name', 'visitors'],
    row: (l) => ({ kind: 'event', value: text(l.name, 200) }),
  },
}

export interface TrafficImport {
  id: string
  projectId: string
  tool: ImportTool
  fileName: string
  firstDay: string
  lastDay: string
  pageviews: number
  visitors: number
  createdBy: string
  createdAt: Date
}

/** The imports of some products (null: all), newest first. */
export async function listTrafficImports(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
): Promise<TrafficImport[]> {
  if (projectIds?.length === 0) return []
  let query = db
    .selectFrom('traffic_import')
    .select([
      'id',
      'project_id',
      'tool',
      'file_name',
      sql<string>`to_char(first_day, 'YYYY-MM-DD')`.as('first_day'),
      sql<string>`to_char(last_day, 'YYYY-MM-DD')`.as('last_day'),
      'pageviews',
      'visitors',
      'created_by',
      'created_at',
    ])
    .where('org_id', '=', orgId)
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  const rows = await query.orderBy('created_at', 'desc').orderBy('id').execute()
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    tool: r.tool,
    fileName: r.file_name,
    firstDay: r.first_day,
    lastDay: r.last_day,
    pageviews: Number(r.pageviews),
    visitors: Number(r.visitors),
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export async function getTrafficImport(
  db: Db,
  orgId: string,
  id: string,
): Promise<TrafficImport | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  const all = await listTrafficImports(db, orgId, null)
  return all.find((i) => i.id === id) ?? null
}

export async function saveTrafficImport(
  db: Db,
  input: Omit<TrafficImport, 'id' | 'createdAt'> & { orgId: string },
): Promise<string> {
  const id = randomUUID()
  await db
    .insertInto('traffic_import')
    .values({
      id,
      org_id: input.orgId,
      project_id: input.projectId,
      tool: input.tool,
      file_name: input.fileName.slice(0, 300),
      first_day: input.firstDay,
      last_day: input.lastDay,
      pageviews: input.pageviews,
      visitors: input.visitors,
      created_by: input.createdBy.slice(0, 200),
    })
    .execute()
  return id
}

export async function deleteTrafficImport(db: Db, orgId: string, id: string) {
  await db.deleteFrom('traffic_import').where('org_id', '=', orgId).where('id', '=', id).execute()
}

/**
 * True when an import of these products (null: all) has days between `from`
 * and `to`: the pages that add imported history ask first, so ClickHouse reads
 * the imported rows only where some exist. A day of margin each side covers
 * every time zone.
 */
export async function hasTrafficImports(
  db: Db,
  orgId: string,
  projectIds: string[] | null,
  from: Date,
  to: Date,
): Promise<boolean> {
  if (projectIds?.length === 0) return false
  const day = 86_400_000
  let query = db
    .selectFrom('traffic_import')
    .select('id')
    .where('org_id', '=', orgId)
    .where('first_day', '<=', new Date(to.getTime() + day).toISOString().slice(0, 10))
    .where('last_day', '>=', new Date(from.getTime() - day).toISOString().slice(0, 10))
  if (projectIds) query = query.where('project_id', 'in', projectIds)
  return (await query.limit(1).executeTakeFirst()) !== undefined
}
