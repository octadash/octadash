import { connect } from 'node:tls'
import { assertPublicUrl, readLimited } from './net'
import { chosenTrouble, readStatusPage, readsApi, statusDown } from './status-page'
import { addStage, NO_STAGES, type Stages, timedFetch } from './timing'

export const USER_AGENT = 'OctadashUptime/1.0 (+https://github.com/octadash/octadash)'

const MAX_REDIRECTS = 6
const DEFAULT_TIMEOUT_MS = 15_000
/** Enough to tell a health answer from an HTML page; the rest of the body is skipped. */
const BODY_LIMIT = 4096
/** With a keyword to find, more of the page is read. */
const KEYWORD_BODY_LIMIT = 65_536
/** A provider's status page lists every component and incident: read it whole. */
const STATUS_BODY_LIMIT = 1_048_576
/** Kept from a failed check's body: enough to read the error page. */
const ANSWER_BODY_CHARS = 1024

/**
 * site: the address answers with a page (2xx or 3xx after redirects).
 * health: a health endpoint answers 2xx with something that is not HTML, so a
 * framework's "not found" page served with 200 does not count as healthy.
 * status: a provider's status page (Statuspage, incident.io or Datadog JSON);
 * down while the provider reports a partial or full outage, of the whole page
 * or of the parts chosen.
 */
export type CheckKind = 'site' | 'health' | 'status'

export interface TlsInfo {
  validTo: string
  daysLeft: number
  issuer: string | null
  /** The certificate chain is valid for the host name. */
  trusted: boolean
}

/** What one uptime check learned. Only facts read from the response, nothing guessed. */
export interface CheckResult {
  url: string
  up: boolean
  /** Final status code after redirects, or null when nothing answered. */
  status: number | null
  /** Time until the final response headers arrived, redirects included. */
  durationMs: number | null
  /** Where that time went, redirects summed. Only measured on real connections. */
  stages: Stages
  /** Why the check failed: a network code (ENOTFOUND, ECONNREFUSED), "timeout", "HTTP 503". */
  error: string | null
  /** The address the monitored host resolved to, before any redirect. Null when it did not resolve. */
  ip: string | null
  finalUrl: string | null
  redirects: string[]
  /** Plain http on the final host sends people to https. Null when it could not be checked. */
  httpsRedirect: boolean | null
  tls: TlsInfo | null
  /**
   * What the server answered when the check failed: its headers (cookies
   * left out) and the start of the body. Null when it was up or did not answer.
   */
  answer: { headers: Record<string, string>; body: string } | null
}

export interface CheckOptions {
  kind?: CheckKind
  timeoutMs?: number
  /** Let the worker reach private addresses. Only for local development. */
  allowPrivate?: boolean
  /** Also check the http to https redirect and the certificate (the slower parts). */
  deep?: boolean
  /**
   * Text the page must contain (or, with `absent`, must not), read from the
   * first 64 KB of the body: a page that answers 200 with "Maintenance" is down.
   */
  keyword?: { text: string; absent?: boolean } | null
  /** Status pages: the parts the product uses ("Group › Name"); empty for the whole page. */
  statusParts?: readonly string[]
  fetch?: typeof fetch
  inspectTls?: (host: string, port: number) => Promise<TlsInfo | null>
  now?: () => number
}

type Fetch = typeof fetch
type Timed = ReturnType<typeof timedFetch>

async function request(
  doFetch: Fetch | Timed,
  timed: boolean,
  url: URL,
  allowPrivate: boolean,
  timeoutMs: number,
  stages: Stages,
  now: () => number,
  onAddress?: (ip: string | null) => void,
): Promise<Response> {
  const lookupAt = now()
  const ip = await assertPublicUrl(url, allowPrivate)
  if (!isIpHost(url.hostname)) stages.dnsMs = addStage(stages.dnsMs, now() - lookupAt)
  onAddress?.(ip)
  const init: RequestInit = {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': USER_AGENT, accept: '*/*' },
  }
  if (!timed) return (doFetch as Fetch)(url, init)
  const answer = await (doFetch as Timed)(url, init, ip)
  stages.connectMs = addStage(stages.connectMs, answer.connectMs)
  stages.tlsMs = addStage(stages.tlsMs, answer.tlsMs)
  stages.firstByteMs = addStage(stages.firstByteMs, answer.firstByteMs)
  return answer.response
}

function isIpHost(hostname: string) {
  return /^[\d.]+$/.test(hostname) || hostname.startsWith('[')
}

/** Follows redirects by hand so each hop goes through the address check. */
async function follow(
  doFetch: Fetch | Timed,
  timed: boolean,
  start: URL,
  allowPrivate: boolean,
  timeoutMs: number,
  stages: Stages,
  now: () => number,
  onAddress: (ip: string | null) => void,
): Promise<{ response: Response; url: URL; redirects: string[] }> {
  let url = start
  const redirects: string[] = []
  for (let hop = 0; ; hop++) {
    const response = await request(
      doFetch,
      timed,
      url,
      allowPrivate,
      timeoutMs,
      stages,
      now,
      hop === 0 ? onAddress : undefined,
    )
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) {
      return { response, url, redirects }
    }
    await response.body?.cancel().catch(() => {})
    if (hop >= MAX_REDIRECTS) throw new Error('too many redirects')
    url = new URL(location, url)
    redirects.push(url.href)
  }
}

/**
 * The response headers of an address after its redirects, with the same
 * address check as the monitors: for the security checks, once a day. The
 * body is not read.
 */
export async function fetchHeaders(
  target: string,
  options: { allowPrivate?: boolean; fetch?: Fetch; timeoutMs?: number } = {},
): Promise<{ url: string; status: number; headers: Headers }> {
  const { response, url } = await follow(
    options.fetch ?? fetch,
    false,
    new URL(target),
    options.allowPrivate ?? false,
    options.timeoutMs ?? 15_000,
    { ...NO_STAGES },
    () => performance.now(),
    () => {},
  )
  await response.body?.cancel().catch(() => {})
  return { url: url.href, status: response.status, headers: response.headers }
}

/**
 * One GET that follows no redirect, with its body read up to `limit` bytes:
 * the security checks ask whether a file answers at an exact address, and a
 * redirect (to a login or the home page) means it does not.
 */
export async function fetchExact(
  target: string,
  options: { allowPrivate?: boolean; fetch?: Fetch; timeoutMs?: number; limit?: number } = {},
): Promise<{ status: number; contentType: string; body: string }> {
  const response = await request(
    options.fetch ?? fetch,
    false,
    new URL(target),
    options.allowPrivate ?? false,
    options.timeoutMs ?? 10_000,
    { ...NO_STAGES },
    () => performance.now(),
  )
  const contentType = response.headers.get('content-type') ?? ''
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {})
    return { status: response.status, contentType, body: '' }
  }
  return {
    status: response.status,
    contentType,
    body: await readLimited(response, options.limit ?? 16_384),
  }
}

/** A page read for the SEO checks: where it landed, how it answered and its start. */
export interface PageRead {
  url: string
  status: number
  headers: Headers
  /** The first `maxBytes` of the body, as text. */
  body: string
  /** Each address a redirect went to, in order. */
  redirects: string[]
}

/**
 * Reads an address after its redirects, with the same address check as the
 * monitors, keeping the first `maxBytes` of the body (256 KB by default): the
 * SEO checks read robots.txt, sitemaps and pages with it once a day.
 */
export async function fetchPage(
  target: string,
  options: { allowPrivate?: boolean; fetch?: Fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<PageRead> {
  const { response, url, redirects } = await follow(
    options.fetch ?? fetch,
    false,
    new URL(target),
    options.allowPrivate ?? false,
    options.timeoutMs ?? 15_000,
    { ...NO_STAGES },
    () => performance.now(),
    () => {},
  )
  const max = options.maxBytes ?? 262_144
  let body = ''
  const reader = response.body?.getReader()
  if (reader) {
    const decoder = new TextDecoder()
    while (body.length < max) {
      const { done, value } = await reader.read()
      if (done) break
      body += decoder.decode(value, { stream: true })
    }
    await reader.cancel().catch(() => {})
  }
  return { url: url.href, status: response.status, headers: response.headers, body, redirects }
}

/** Does plain http on this host send people to https? */
async function checkHttpsRedirect(
  doFetch: Fetch,
  host: string,
  allowPrivate: boolean,
): Promise<boolean | null> {
  try {
    const response = await request(
      doFetch,
      false,
      new URL(`http://${host}/`),
      allowPrivate,
      8_000,
      { ...NO_STAGES },
      () => performance.now(),
    )
    await response.body?.cancel().catch(() => {})
    const location = response.headers.get('location')
    return response.status >= 300 && response.status < 400 && !!location?.startsWith('https://')
  } catch {
    return null
  }
}

/** Reads the certificate the server presents, without failing on a bad one. */
export function inspectTls(host: string, port = 443): Promise<TlsInfo | null> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, servername: host, rejectUnauthorized: false })
    const done = (value: TlsInfo | null) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(8_000, () => done(null))
    socket.once('error', () => done(null))
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate()
      if (!cert?.valid_to) return done(null)
      const validTo = new Date(cert.valid_to)
      const issuer = cert.issuer?.O ?? cert.issuer?.CN ?? null
      done({
        validTo: validTo.toISOString(),
        daysLeft: Math.floor((validTo.getTime() - Date.now()) / 86_400_000),
        issuer: Array.isArray(issuer) ? (issuer[0] ?? null) : issuer,
        trusted: socket.authorized,
      })
    })
  })
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (error.name === 'TimeoutError') return 'timeout'
  const { code, cause } = error as Error & {
    code?: string
    cause?: { code?: string; name?: string; message?: string }
  }
  if (cause?.name === 'TimeoutError' || cause?.message === 'timeout') return 'timeout'
  return cause?.code ?? code ?? error.message
}

/** Decides if a final response means "up" for this kind of monitor. */
export function isUp(kind: CheckKind, status: number, contentType: string, body: string): boolean {
  if (kind === 'status') return status >= 200 && status < 300 && readStatus(body) !== null
  if (kind === 'health') {
    return status >= 200 && status < 300 && !contentType.includes('html') && !/^\s*</.test(body)
  }
  return status >= 200 && status < 400
}

/**
 * Checks one address the way a visitor would reach it. Never reads more than a
 * few KB of the body, so checking a heavy page stays cheap.
 */
export async function checkUrl(input: string, options: CheckOptions = {}): Promise<CheckResult> {
  const kind = options.kind ?? 'site'
  const allowPrivate = options.allowPrivate ?? false
  const now = options.now ?? (() => performance.now())
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  // A given fetch (tests) cannot be timed; the real one opens its own connections.
  const timed = !options.fetch
  const doFetch = options.fetch ?? timedFetch({ now, timeoutMs })
  const stages: Stages = { ...NO_STAGES }
  const empty: CheckResult = {
    url: input,
    up: false,
    status: null,
    durationMs: null,
    stages: NO_STAGES,
    error: null,
    ip: null,
    finalUrl: null,
    redirects: [],
    httpsRedirect: null,
    tls: null,
    answer: null,
  }

  let url: URL
  try {
    url = new URL(input)
  } catch {
    return { ...empty, error: 'invalid url' }
  }

  const started = now()
  let ip: string | null = null
  let page: Awaited<ReturnType<typeof follow>>
  try {
    page = await follow(doFetch, timed, url, allowPrivate, timeoutMs, stages, now, (address) => {
      ip = address
    })
  } catch (error) {
    return {
      ...empty,
      ip,
      durationMs: Math.round(now() - started),
      stages,
      error: describeError(error),
    }
  }
  const durationMs = Math.round(now() - started)
  const { status } = page.response
  const contentType = page.response.headers.get('content-type') ?? ''
  const keyword = options.keyword?.text && kind !== 'status' ? options.keyword : null
  const body = await readLimited(
    page.response,
    kind === 'status' ? STATUS_BODY_LIMIT : keyword ? KEYWORD_BODY_LIMIT : BODY_LIMIT,
  ).catch(() => '')
  if (kind === 'status' && readsApi(input)) {
    // No status page to read: the provider's API answering is the sign.
    const up = status >= 200 && status < 300
    return {
      ...empty,
      up,
      status,
      durationMs,
      error: up ? null : `HTTP ${status}`,
      ip,
      finalUrl: page.url.href,
      redirects: page.redirects,
      answer: up ? null : answerOf(page.response.headers, body),
    }
  }
  if (kind === 'status') {
    const read = status >= 200 && status < 300 ? readStatus(body) : null
    const chosen = options.statusParts ?? []
    const down = read === null || statusDown(read, chosen)
    const trouble = read && chosen.length > 0 ? chosenTrouble(read, chosen) : null
    // What the provider says is kept whenever it is not all good (for the
    // parts chosen, when there are some), without the list of every part.
    const said = read
      ? {
          indicator: read.indicator,
          description: read.description,
          incidents: read.incidents,
          components: trouble ?? read.components,
        }
      : null
    const quiet = read && (trouble ? trouble.length === 0 : read.indicator === 'none')
    return {
      ...empty,
      up: !down,
      status,
      durationMs,
      error: down
        ? read
          ? trouble
            ? `provider part ${trouble.find((p) => p.status.endsWith('outage'))?.name ?? ''}`
            : `provider ${read.indicator}`
          : 'not a status page'
        : null,
      ip,
      finalUrl: page.url.href,
      redirects: page.redirects,
      answer: quiet
        ? null
        : said
          ? { headers: {}, body: JSON.stringify(said).slice(0, ANSWER_BODY_CHARS * 4) }
          : answerOf(page.response.headers, body),
    }
  }
  const answered = isUp(kind, status, contentType, body)
  const keywordError = !answered || !keyword ? null : keywordProblem(body, keyword)
  const up = answered && !keywordError
  const https = page.url.protocol === 'https:'

  const [httpsRedirect, tls] = options.deep
    ? await Promise.all([
        https
          ? checkHttpsRedirect(options.fetch ?? fetch, page.url.host, allowPrivate)
          : Promise.resolve(false),
        https
          ? (options.inspectTls ?? inspectTls)(page.url.hostname, Number(page.url.port || 443))
          : Promise.resolve(null),
      ])
    : [null, null]

  return {
    ...empty,
    up,
    status,
    durationMs,
    stages,
    error: up
      ? null
      : (keywordError ??
        (kind === 'health' && status < 300 ? 'not a health answer' : `HTTP ${status}`)),
    ip,
    finalUrl: page.url.href,
    redirects: page.redirects,
    httpsRedirect,
    tls,
    answer: up ? null : answerOf(page.response.headers, body),
  }
}

function readStatus(body: string) {
  try {
    return readStatusPage(JSON.parse(body))
  } catch {
    return null
  }
}

function keywordProblem(body: string, keyword: { text: string; absent?: boolean }) {
  const found = body.includes(keyword.text)
  if (keyword.absent) return found ? 'keyword found' : null
  return found ? null : 'keyword missing'
}

/** The answer of a failed check, small: no cookies, the first KB of the body. */
function answerOf(headers: Headers, body: string) {
  const out: Record<string, string> = {}
  let n = 0
  headers.forEach((value, name) => {
    if (n++ >= 40 || /^(set-)?cookie$/i.test(name)) return
    out[name] = value.slice(0, 500)
  })
  return { headers: out, body: body.slice(0, ANSWER_BODY_CHARS) }
}

/**
 * Every part a status page lists, so a monitor can choose the ones its
 * product uses. Null when the address does not answer a status page.
 */
export async function readStatusParts(
  input: string,
  options: Pick<CheckOptions, 'allowPrivate' | 'fetch' | 'timeoutMs'> = {},
) {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  try {
    const page = await follow(
      options.fetch ?? fetch,
      false,
      url,
      options.allowPrivate ?? false,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      { ...NO_STAGES },
      Date.now,
      () => {},
    )
    if (page.response.status < 200 || page.response.status >= 300) return null
    const read = readStatus(await readLimited(page.response, STATUS_BODY_LIMIT))
    return read ? { indicator: read.indicator, parts: read.parts } : null
  } catch {
    return null
  }
}
