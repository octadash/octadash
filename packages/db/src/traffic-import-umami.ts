import {
  type ImportedKind,
  type ImportedTrafficRow,
  type ImportProblem,
  MAX_IMPORT_ROWS,
  type ParsedImport,
  sourceHost,
} from './traffic-import'

/**
 * Umami's history, from its raw events: the CSV Umami Cloud emails (Settings ›
 * Data › Export) or the one a self-hosted Umami gives with the query in the
 * docs. One line per page view (event_type 1) or event (2), with the visitor's
 * session, browser, system, device and country. Octadash adds them up by day
 * the way it counts its own: a visit is one visitor in one day, a bounce a
 * visit that saw one page, its entry the first page and its exit the last.
 * Query strings are not kept (they can carry personal data); the UTM fields
 * are read from them when the export has no utm_ columns.
 */

/** The columns an Umami export must have. */
export const UMAMI_COLUMNS = ['created_at', 'session_id', 'url_path', 'event_type'] as const

/** Umami's browser codes (detect-browser) as the Octadash script names them. */
const BROWSERS: Record<string, string> = {
  chrome: 'Chrome',
  crios: 'Chrome',
  'chromium-webview': 'Chrome',
  firefox: 'Firefox',
  fxios: 'Firefox',
  safari: 'Safari',
  ios: 'Safari',
  'ios-webview': 'Safari',
  edge: 'Edge',
  'edge-chromium': 'Edge',
  'edge-ios': 'Edge',
  opera: 'Opera',
  'opera-mini': 'Opera',
  samsung: 'Samsung Internet',
  yandexbrowser: 'Yandex',
}

/** Umami's system names ("Windows 10", "Mac OS", "Android OS") as the script names them. */
export function umamiSystem(name: string): string {
  const value = name.trim().toLowerCase()
  if (!value) return ''
  if (value.startsWith('windows')) return 'Windows'
  if (value.startsWith('mac')) return 'macOS'
  if (value === 'ios') return 'iOS'
  if (value.startsWith('android')) return 'Android'
  if (value.startsWith('chrome os')) return 'ChromeOS'
  if (value === 'linux') return 'Linux'
  return name.trim().slice(0, 100)
}

export function umamiBrowser(code: string): string {
  const value = code.trim().toLowerCase()
  if (!value) return ''
  return BROWSERS[value] ?? code.trim().slice(0, 100)
}

const DEVICES: Record<string, string> = {
  desktop: 'desktop',
  laptop: 'desktop',
  mobile: 'mobile',
  tablet: 'tablet',
}

/** One CSV line at a time (RFC 4180), so a big export never sits whole in memory twice. */
export function* csvLines(text: string): Generator<string[]> {
  let row: string[] = []
  let field = ''
  let quoted = false
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      if (row.length > 1 || row[0] !== '') yield row
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    yield row
  }
}

/** "2024-03-01 12:34:56.789" (UTC, as Umami writes it) or ISO 8601, as milliseconds. */
export function umamiTime(value: string): number | null {
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text)) return null
  const iso = text.replace(' ', 'T')
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`
  const ms = Date.parse(zoned)
  return Number.isFinite(ms) ? ms : null
}

/** The calendar day of an instant in a time zone, cached by quarter hour (zones move by 15 minutes at least). */
function dayIn(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const cache = new Map<number, string>()
  return (ms: number) => {
    const slot = Math.floor(ms / 900_000)
    let day = cache.get(slot)
    if (day === undefined) {
      day = format.format(new Date(slot * 900_000))
      cache.set(slot, day)
    }
    return day
  }
}

function utmOf(query: string) {
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
  return {
    source: params.get('utm_source') ?? '',
    medium: params.get('utm_medium') ?? '',
    campaign: params.get('utm_campaign') ?? '',
  }
}

const cut = (value: string | undefined, max = 1000) => (value ?? '').trim().slice(0, max)

interface Visit {
  day: string
  first: number
  last: number
  views: number
  entry: string
  entryAt: number
  exit: string
  exitAt: number
  referrer: string
  utmSource: string
  utmMedium: string
  utmCampaign: string
}

interface Tally {
  sessions: Set<string>
  pageviews: number
  events: number
  extra?: Record<string, string>
}

/**
 * Reads the raw events of an Umami export, in the organization's time zone
 * (Umami writes UTC). Lines other than page views and events (performance,
 * identify) are skipped; a line without a time or session is refused.
 */
export function parseUmami(
  files: { name: string; text: string }[],
  timeZone: string,
): ParsedImport | ImportProblem {
  const toDay = dayIn(timeZone)
  const visits = new Map<string, Visit>()
  const tallies = new Map<string, Tally>()
  const tally = (kind: ImportedKind, day: string, value: string, session: string) => {
    const key = `${kind}\u0000${day}\u0000${value}`
    let t = tallies.get(key)
    if (!t) {
      t = { sessions: new Set(), pageviews: 0, events: 0 }
      tallies.set(key, t)
    }
    t.sessions.add(session)
    return t
  }
  const eventsByDay = new Map<string, number>()
  let lines = 0
  for (const file of files) {
    const rows = csvLines(file.text)
    const header: string[] | undefined = rows.next().value ?? undefined
    const columns = (header ?? []).map((c) => c.trim().toLowerCase())
    for (const column of UMAMI_COLUMNS) {
      if (!columns.includes(column)) return { kind: 'columns', file: file.name, column }
    }
    const at = (name: string) => columns.indexOf(name)
    const col = {
      time: at('created_at'),
      session: at('session_id'),
      path: at('url_path'),
      query: at('url_query'),
      type: at('event_type'),
      name: at('event_name'),
      referrer: at('referrer_domain'),
      host: at('hostname'),
      utmSource: at('utm_source'),
      utmMedium: at('utm_medium'),
      utmCampaign: at('utm_campaign'),
      browser: at('browser'),
      os: at('os'),
      device: at('device'),
      country: at('country'),
      region: columns.includes('region') ? at('region') : at('subdivision1'),
      city: at('city'),
      screen: at('screen'),
      language: at('language'),
      title: at('page_title'),
    }
    const get = (line: string[], i: number) => (i < 0 ? '' : (line[i] ?? ''))
    let n = 1
    for (const line of rows) {
      n++
      const type = get(line, col.type).trim()
      if (type !== '1' && type !== '2') continue
      const ms = umamiTime(get(line, col.time))
      const session = get(line, col.session).trim()
      if (ms === null || !session) return { kind: 'line', file: file.name, line: n }
      if (++lines > MAX_IMPORT_ROWS) return { kind: 'too_many' }
      const day = toDay(ms)
      if (type === '2') {
        eventsByDay.set(day, (eventsByDay.get(day) ?? 0) + 1)
        const name = cut(get(line, col.name), 200)
        if (name) tally('event', day, name, session).events++
        continue
      }
      const path = cut(get(line, col.path)) || '/'
      tally('page', day, path, session).pageviews++
      const title = cut(get(line, col.title), 300)
      if (title) tally('title', day, `${path}\u0000${title}`, session).pageviews++
      const sessionDims: [ImportedKind, string][] = [
        [
          'country',
          /^[A-Z]{2}$/.test(get(line, col.country).trim().toUpperCase())
            ? get(line, col.country).trim().toUpperCase()
            : '',
        ],
        ['device', DEVICES[get(line, col.device).trim().toLowerCase()] ?? ''],
        ['browser', umamiBrowser(get(line, col.browser))],
        ['os', umamiSystem(get(line, col.os))],
        ['region', cut(get(line, col.region), 100)],
        ['city', cut(get(line, col.city), 200)],
        ['screen', cut(get(line, col.screen), 50)],
        ['language', cut(get(line, col.language), 50)],
      ]
      for (const [kind, value] of sessionDims) {
        if (value || kind === 'country' || kind === 'device' || kind === 'browser' || kind === 'os')
          tally(kind, day, value, session).pageviews++
      }
      const key = `${session}\u0000${day}`
      let visit = visits.get(key)
      if (!visit) {
        const host = cut(get(line, col.host), 300)
          .replace(/^www\./, '')
          .toLowerCase()
        const domain = cut(get(line, col.referrer), 300)
        const referrer = sourceHost('', domain)
        const fromQuery = col.utmSource < 0 ? utmOf(get(line, col.query)) : null
        visit = {
          day,
          first: ms,
          last: ms,
          views: 0,
          entry: path,
          entryAt: ms,
          exit: path,
          exitAt: ms,
          referrer: referrer && referrer !== host ? referrer : '',
          utmSource: cut(fromQuery ? fromQuery.source : get(line, col.utmSource), 300),
          utmMedium: cut(fromQuery ? fromQuery.medium : get(line, col.utmMedium), 300),
          utmCampaign: cut(fromQuery ? fromQuery.campaign : get(line, col.utmCampaign), 300),
        }
        visits.set(key, visit)
      }
      visit.views++
      if (ms < visit.first) visit.first = ms
      if (ms > visit.last) visit.last = ms
      if (ms < visit.entryAt) {
        visit.entry = path
        visit.entryAt = ms
      }
      if (ms >= visit.exitAt) {
        visit.exit = path
        visit.exitAt = ms
      }
    }
  }

  const rows: ImportedTrafficRow[] = []
  const blank = {
    referrer_host: '',
    utm_source: '',
    utm_medium: '',
    utm_campaign: '',
    visitors: 0,
    pageviews: 0,
    visits: 0,
    bounces: 0,
    duration: 0,
    events: 0,
  }
  for (const [key, t] of tallies) {
    const [kind, day, value] = key.split('\u0000') as [ImportedKind, string, string]
    const title = kind === 'title'
    const [path, name] = title ? value.split('\u0000') : [value, '']
    rows.push({
      ...blank,
      day,
      kind,
      value: title ? (path ?? '') : value,
      visitors: t.sessions.size,
      pageviews: t.pageviews,
      events: t.events,
      raw: JSON.stringify(title ? { tool: 'umami', path, title: name } : { tool: 'umami' }),
    })
  }

  type Group = { visits: number; pageviews: number; bounces: number; duration: number }
  const groups = new Map<string, Group & { row: Partial<ImportedTrafficRow> }>()
  const add = (key: string, row: Partial<ImportedTrafficRow>, visit: Visit) => {
    let g = groups.get(key)
    if (!g) {
      g = { visits: 0, pageviews: 0, bounces: 0, duration: 0, row }
      groups.set(key, g)
    }
    g.visits++
    g.pageviews += visit.views
    if (visit.views === 1) g.bounces++
    g.duration += Math.round((visit.last - visit.first) / 1000)
  }
  for (const visit of visits.values()) {
    const { day } = visit
    add(`total\u0000${day}`, { day, kind: 'total', value: '' }, visit)
    add(`entry\u0000${day}\u0000${visit.entry}`, { day, kind: 'entry', value: visit.entry }, visit)
    add(`exit\u0000${day}\u0000${visit.exit}`, { day, kind: 'exit', value: visit.exit }, visit)
    add(
      ['source', day, visit.referrer, visit.utmSource, visit.utmMedium, visit.utmCampaign].join(
        '\u0000',
      ),
      {
        day,
        kind: 'source',
        value: '',
        referrer_host: visit.referrer,
        utm_source: visit.utmSource,
        utm_medium: visit.utmMedium,
        utm_campaign: visit.utmCampaign,
      },
      visit,
    )
  }
  const daysWithVisits = new Set<string>()
  for (const g of groups.values()) {
    const kind = g.row.kind as ImportedKind
    if (kind === 'total') daysWithVisits.add(g.row.day as string)
    rows.push({
      ...blank,
      ...g.row,
      day: g.row.day as string,
      kind,
      value: g.row.value as string,
      // A visit is one visitor in one day, so each day's visitors are its visits.
      visitors: g.visits,
      pageviews: g.pageviews,
      visits: g.visits,
      bounces: g.bounces,
      duration: g.duration,
      events: kind === 'total' ? (eventsByDay.get(g.row.day as string) ?? 0) : 0,
      raw: JSON.stringify({ tool: 'umami' }),
    })
  }
  for (const [day, events] of eventsByDay) {
    if (daysWithVisits.has(day)) continue
    rows.push({ ...blank, day, kind: 'total', value: '', events, raw: '{"tool":"umami"}' })
  }
  if (rows.length > MAX_IMPORT_ROWS) return { kind: 'too_many' }
  return { rows, tables: files.map((f) => f.name) }
}
