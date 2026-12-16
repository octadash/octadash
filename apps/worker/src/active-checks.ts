import { connect } from 'node:net'
import type { FindingSeverity } from '@octadash/db'
import type { CheckRun } from './security-checks'

/**
 * The active security checks: requests a normal visitor would not make
 * (files that should not be public, database ports). They run only on
 * domains the organization proved are its own, so Octadash never scans
 * someone else's site.
 */

export interface ExactAnswer {
  status: number
  contentType: string
  body: string
}

/** One GET that follows no redirect; see `fetchExact` in @octadash/uptime. */
export type ExactFetch = (url: string) => Promise<ExactAnswer>

interface ExposedFile {
  check: string
  paths: string[]
  severity: FindingSeverity
  /** True when the answer is the file itself, not a page that answers every path. */
  looksReal: (answer: ExactAnswer) => boolean
}

const isHtml = (answer: ExactAnswer) =>
  /html/i.test(answer.contentType) || /^\s*</.test(answer.body)

/** Files that, when public, hand over secrets, source code or data. */
export const EXPOSED_FILES: ExposedFile[] = [
  {
    check: 'exposed_env',
    paths: ['/.env'],
    severity: 'critical',
    looksReal: (a) => !isHtml(a) && /^\s*(export\s+)?[A-Z][A-Z0-9_]*\s*=/m.test(a.body),
  },
  {
    check: 'exposed_git',
    paths: ['/.git/config'],
    severity: 'critical',
    looksReal: (a) => !isHtml(a) && /^\s*\[core\]/m.test(a.body),
  },
  {
    check: 'exposed_sql',
    paths: ['/dump.sql', '/backup.sql', '/database.sql', '/db.sql'],
    severity: 'critical',
    looksReal: (a) =>
      !isHtml(a) &&
      /(CREATE TABLE|INSERT INTO|PostgreSQL database dump|MySQL dump|MariaDB dump)/i.test(a.body),
  },
  {
    check: 'exposed_status',
    paths: ['/server-status'],
    severity: 'high',
    looksReal: (a) => /Apache Server Status|Server uptime:|Total accesses:/i.test(a.body),
  },
]

/** Every request of one run, so tests and the docs agree on what is asked. */
export const EXPOSED_PATHS = EXPOSED_FILES.flatMap((f) => f.paths)

/**
 * Asks one origin (`https://app.example.com`) for each file. A file found is
 * a finding on its own address; an origin that answered nothing at all (down)
 * judges nothing, so an outage never resolves a finding.
 */
export async function exposedFileFindings(
  origin: string,
  fetchExact: ExactFetch,
  monitorId: string | null,
): Promise<CheckRun> {
  const run: CheckRun = { ran: [], found: [] }
  let answered = false
  for (const file of EXPOSED_FILES) {
    const hits: string[] = []
    let asked = 0
    for (const path of file.paths) {
      const url = `${origin}${path}`
      try {
        const answer = await fetchExact(url)
        answered = true
        asked++
        if (answer.status === 200 && file.looksReal(answer)) hits.push(url)
      } catch {
        // Not reached: judged on another day.
      }
    }
    if (asked < file.paths.length) continue
    run.ran.push({ check: file.check, asset: origin })
    if (hits.length > 0)
      run.found.push({
        check: file.check,
        asset: origin,
        severity: file.severity,
        monitorId,
        detail: { urls: hits },
      })
  }
  return answered ? run : { ran: [], found: [] }
}

/** Scripts of a page looked at for a public source map. */
const SCRIPTS_PER_PAGE = 5

/** The page's own scripts (same host), from its HTML. */
export function ownScripts(pageUrl: string, html: string): string[] {
  const page = new URL(pageUrl)
  const found = new Set<string>()
  for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1] as string, page)
      if (url.host !== page.host || !/\.m?js$/i.test(url.pathname)) continue
      url.hash = ''
      found.add(url.href)
    } catch {
      // A broken src is the page's problem, not a finding.
    }
    if (found.size >= SCRIPTS_PER_PAGE) break
  }
  return [...found]
}

/**
 * Public source maps: the original code of the page's scripts, comments
 * included. Low severity, since many sites publish them on purpose.
 */
export async function sourceMapFindings(
  pageUrl: string,
  fetchExact: ExactFetch,
  readPage: (url: string) => Promise<string | null>,
  monitorId: string | null,
): Promise<CheckRun> {
  const html = await readPage(pageUrl).catch(() => null)
  if (html == null) return { ran: [], found: [] }
  const origin = new URL(pageUrl).origin
  const maps: string[] = []
  for (const script of ownScripts(pageUrl, html)) {
    try {
      const answer = await fetchExact(`${script}.map`)
      if (answer.status === 200 && /"mappings"\s*:/.test(answer.body)) maps.push(`${script}.map`)
    } catch {
      // Not reached: no verdict on this script.
    }
  }
  const run: CheckRun = { ran: [{ check: 'source_map', asset: origin }], found: [] }
  if (maps.length > 0)
    run.found.push({
      check: 'source_map',
      asset: origin,
      severity: 'low',
      monitorId,
      detail: { urls: maps },
    })
  return run
}

/** Database and admin ports that should never answer from the internet. */
export const DATABASE_PORTS: Record<number, string> = {
  5432: 'PostgreSQL',
  3306: 'MySQL',
  6379: 'Redis',
  27017: 'MongoDB',
  8123: 'ClickHouse HTTP',
  9000: 'ClickHouse',
}

/** True when the port accepts a TCP connection within the timeout. */
export type PortProbe = (ip: string, port: number) => Promise<boolean | null>

const PORT_TIMEOUT_MS = 3_000

/**
 * Connects and leaves. True when the port accepted, false when it refused or
 * stayed silent (a firewall that drops), null on any other error.
 */
export const probePort: PortProbe = (ip, port) =>
  new Promise((resolve) => {
    const socket = connect({ host: ip, port })
    const done = (value: boolean | null) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(PORT_TIMEOUT_MS, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', (err: NodeJS.ErrnoException) =>
      done(err.code === 'ECONNREFUSED' || err.code === 'EHOSTUNREACH' ? false : null),
    )
  })

/**
 * The database ports of one server, reached at `ip` and named by a host that
 * points to it. A port that answered is critical: anyone can try passwords
 * on it, and a database left with the default one is read in minutes.
 */
export async function portFindings(
  host: string,
  ip: string,
  probe: PortProbe,
  monitorId: string | null,
): Promise<CheckRun> {
  const run: CheckRun = { ran: [], found: [] }
  const ports = Object.keys(DATABASE_PORTS).map(Number)
  const answers = await Promise.all(ports.map((port) => probe(ip, port)))
  ports.forEach((port, i) => {
    const open = answers[i]
    if (open == null) return
    const asset = `${host}:${port}`
    run.ran.push({ check: 'open_port', asset })
    if (open)
      run.found.push({
        check: 'open_port',
        asset,
        severity: 'critical',
        monitorId,
        detail: { port, service: DATABASE_PORTS[port], ip },
      })
  })
  return run
}
