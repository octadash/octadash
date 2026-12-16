import type { FindingSeen, FindingSeverity } from '@octadash/db'
import type { TlsReport } from '@octadash/uptime/tls'
import { parse } from 'tldts'

/**
 * The passive security checks: what a product's own pages and DNS say, with
 * no request a normal visitor would not make. Each returns what it could
 * judge (`ran`) and what it found, so a check that could not run never
 * resolves a finding.
 */
export interface CheckRun {
  ran: { check: string; asset: string }[]
  found: FindingSeen[]
}

const empty = (): CheckRun => ({ ran: [], found: [] })

/** 180 days: the least max-age the HSTS preload list and most guides accept. */
export const HSTS_MIN_SECONDS = 15_552_000

/** The checks one page's response headers feed. */
export const HEADER_CHECKS = [
  'hsts',
  'csp',
  'frame',
  'nosniff',
  'referrer',
  'cookie_secure',
  'cookie_httponly',
  'cookie_samesite',
] as const

/**
 * Security headers and cookies of one address's final response. A page
 * (`site`) is judged on all of them; an API (`health`) only on HSTS and its
 * cookies, since it renders nothing a browser could frame or run.
 */
export function headerFindings(
  kind: 'site' | 'health',
  finalUrl: string,
  headers: Headers,
  asset: string,
  monitorId: string | null,
): CheckRun {
  const run = empty()
  const add = (check: string, severity: FindingSeverity, problem: boolean, detail = {}) => {
    run.ran.push({ check, asset })
    if (problem) run.found.push({ check, asset, severity, monitorId, detail })
  }
  const https = finalUrl.startsWith('https:')
  if (https) {
    const hsts = headers.get('strict-transport-security')
    const maxAge = Number(/max-age\s*=\s*"?(\d+)/i.exec(hsts ?? '')?.[1] ?? Number.NaN)
    add('hsts', 'high', !hsts || !(maxAge >= HSTS_MIN_SECONDS), {
      value: hsts,
    })
  }
  if (kind === 'site') {
    const csp = headers.get('content-security-policy')
    add('csp', 'medium', !csp)
    const frameAncestors = /(^|;)\s*frame-ancestors\s/i.test(csp ?? '')
    const xfo = headers.get('x-frame-options')
    add('frame', 'medium', !frameAncestors && !/^\s*(deny|sameorigin)\s*$/i.test(xfo ?? ''))
    add('nosniff', 'low', !/^\s*nosniff\s*$/i.test(headers.get('x-content-type-options') ?? ''))
    add('referrer', 'low', !headers.get('referrer-policy'))
  }
  const cookies = headers.getSetCookie().map(parseCookie)
  const without = (flag: 'secure' | 'httponly' | 'samesite') =>
    cookies.filter((c) => !c.flags.has(flag)).map((c) => c.name)
  if (https) {
    const names = without('secure')
    add('cookie_secure', 'high', names.length > 0, { cookies: names })
  }
  const httpOnly = without('httponly')
  add('cookie_httponly', 'low', httpOnly.length > 0, { cookies: httpOnly })
  const sameSite = without('samesite')
  add('cookie_samesite', 'low', sameSite.length > 0, { cookies: sameSite })
  return run
}

function parseCookie(header: string): { name: string; flags: Set<string> } {
  const [pair = '', ...attributes] = header.split(';')
  const name = pair.split('=')[0]?.trim() || '(no name)'
  const flags = new Set(attributes.map((a) => a.split('=')[0]?.trim().toLowerCase() ?? ''))
  return { name, flags }
}

/**
 * The domain a person registered for an address (`app.example.com.br` →
 * `example.com.br`), or null when the host is an IP, has no known suffix, or
 * sits on a platform's shared domain (`x.vercel.app`): then its DNS and its
 * registration are the platform's, not the product's.
 */
export function registeredDomain(host: string): string | null {
  const parsed = parse(host, { allowPrivateDomains: true })
  if (parsed.isIp || !parsed.domain || !parsed.isIcann || parsed.isPrivate) return null
  return parsed.domain
}

export interface TxtResolver {
  resolveTxt(name: string): Promise<string[][]>
}

/** DNS answers that mean "there is no such record", not "the lookup failed". */
const MISSING = new Set(['ENOTFOUND', 'ENODATA', 'NOTFOUND', 'NODATA'])

async function txt(resolver: TxtResolver, name: string): Promise<string[] | null> {
  try {
    return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(''))
  } catch (err) {
    if (MISSING.has((err as { code?: string }).code ?? '')) return []
    return null
  }
}

/** Domains that always publish TXT records, to tell a missing SPF from a resolver that answers no TXT at all. */
const TXT_CONTROLS = ['google.com', 'cloudflare.com']

/**
 * Whether this resolver returns TXT records. Some networks (and sandboxes)
 * answer "no data" to every TXT query; without this, every domain would show
 * SPF and DMARC missing.
 */
export async function resolverAnswersTxt(resolver: TxtResolver): Promise<boolean> {
  for (const name of TXT_CONTROLS) {
    const records = await txt(resolver, name)
    if (records && records.length > 0) return true
  }
  return false
}

/**
 * The domain's email protection: SPF says which servers send its mail, DMARC
 * tells receivers to reject what fails. Without them anyone can send mail
 * "from" the domain. A DMARC with `p=none` only reports.
 */
export async function emailFindings(
  resolver: TxtResolver,
  domain: string,
  monitorId: string | null,
): Promise<CheckRun> {
  const run = empty()
  const [root, dmarc] = await Promise.all([
    txt(resolver, domain),
    txt(resolver, `_dmarc.${domain}`),
  ])
  if (root) {
    run.ran.push({ check: 'spf', asset: domain })
    const spf = root.filter((r) => /^v=spf1(\s|$)/i.test(r))
    // "+all" (or a bare "all") lets every server in the world send as the domain.
    const problem =
      spf.length === 0
        ? 'missing'
        : spf.length > 1
          ? 'several'
          : /(^|\s)\+?all(\s|$)/i.test(spf[0] ?? '')
            ? 'open'
            : null
    if (problem)
      run.found.push({
        check: 'spf',
        asset: domain,
        severity: 'high',
        monitorId,
        detail: { problem, value: spf[0] ?? null },
      })
  }
  if (dmarc) {
    run.ran.push({ check: 'dmarc', asset: domain })
    const record = dmarc.find((r) => /^v=DMARC1\s*(;|$)/i.test(r))
    const policy = /(?:^|;)\s*p\s*=\s*(\w+)/i.exec(record ?? '')?.[1]?.toLowerCase() ?? null
    if (!record || !policy)
      run.found.push({
        check: 'dmarc',
        asset: domain,
        severity: 'high',
        monitorId,
        detail: { problem: 'missing' },
      })
    else if (policy === 'none')
      run.found.push({
        check: 'dmarc',
        asset: domain,
        severity: 'medium',
        monitorId,
        detail: { problem: 'none', value: record },
      })
  }
  return run
}

type Fetch = typeof fetch

const IANA_BOOTSTRAP = 'https://data.iana.org/rdap/dns.json'

/**
 * Looks up when domains expire through RDAP, the registries' public lookup
 * (registro.br for .br, Verisign for .com...). The list of registries is read
 * once per run.
 */
export function createRdap(doFetch: Fetch = fetch) {
  let services: Promise<[string[], string[]][]> | null = null
  const bootstrap = () => {
    services ??= doFetch(IANA_BOOTSTRAP, { signal: AbortSignal.timeout(15_000) })
      .then((r) => (r.ok ? r.json() : { services: [] }))
      .then((body) => (body as { services?: [string[], string[]][] }).services ?? [])
      .catch(() => {
        services = null
        return []
      })
    return services
  }
  return {
    /** When the domain's registration expires; null when the registry does not say. */
    async expiry(domain: string): Promise<Date | null> {
      const tld = domain.slice(domain.lastIndexOf('.') + 1).toLowerCase()
      const base = (await bootstrap()).find(([tlds]) => tlds.includes(tld))?.[1]?.[0]
      if (!base) return null
      try {
        const response = await doFetch(
          new URL(`domain/${domain}`, base.endsWith('/') ? base : `${base}/`),
          {
            headers: { accept: 'application/rdap+json' },
            signal: AbortSignal.timeout(15_000),
          },
        )
        if (!response.ok) return null
        const body = (await response.json()) as {
          events?: { eventAction?: string; eventDate?: string }[]
        }
        const date = body.events?.find((e) => e.eventAction === 'expiration')?.eventDate
        const at = date ? new Date(date) : null
        return at && !Number.isNaN(at.getTime()) ? at : null
      } catch {
        return null
      }
    },
  }
}

export type Rdap = ReturnType<typeof createRdap>

/** Days until `at`, rounded down; negative once it passed. */
export function daysUntil(at: Date, now: Date): number {
  return Math.floor((at.getTime() - now.getTime()) / 86_400_000)
}

/** The domain registration finding: high within 30 days, critical within 7 or once it passed. */
export function expiryFinding(
  domain: string,
  expiresAt: Date,
  now: Date,
  monitorId: string | null,
): CheckRun {
  const days = daysUntil(expiresAt, now)
  const run: CheckRun = { ran: [{ check: 'domain_expiry', asset: domain }], found: [] }
  if (days <= 30)
    run.found.push({
      check: 'domain_expiry',
      asset: domain,
      severity: days <= 7 ? 'critical' : 'high',
      monitorId,
      detail: { days, expiresAt: expiresAt.toISOString() },
    })
  return run
}

/** The checks a server's TLS feeds. */
export const TLS_CHECKS = [
  'tls_old',
  'tls_cipher',
  'tls_key',
  'tls_self_signed',
  'tls_chain',
  'tls_revoked',
] as const

/** Certificate errors that mean "no authority vouches for it". */
const SELF_SIGNED = new Set(['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN'])
/** Certificate errors that mean "the server did not send the certificates between it and the authority". */
const INCOMPLETE_CHAIN = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
])

/** RSA keys under this many bits can be broken by a well-funded attacker. */
export const RSA_MIN_BITS = 2048
/** Elliptic-curve keys under this many bits. */
const EC_MIN_BITS = 224

/**
 * What a server's TLS says: old versions it still accepts, ciphers that hide
 * nothing or keep no forward secrecy, a short key, a certificate no authority
 * signed or sent without its chain, or one its authority revoked. Each part is judged only when the
 * handshake that reads it could run. An expired certificate or one for
 * another name is left to the uptime check, which already fails on it.
 */
export function tlsFindings(report: TlsReport, asset: string, monitorId: string | null): CheckRun {
  const run = empty()
  const add = (check: string, severity: FindingSeverity, problem: boolean, detail = {}) => {
    run.ran.push({ check, asset })
    if (problem) run.found.push({ check, asset, severity, monitorId, detail })
  }
  const old = (['TLSv1', 'TLSv1.1'] as const).filter((v) => report.old[v] === true)
  if (old.length > 0 || (report.old.TLSv1 === false && report.old['TLSv1.1'] === false))
    add('tls_old', 'medium', old.length > 0, { versions: old })
  if (report.anonymous !== null || report.forwardSecrecy !== null) {
    const problem = report.anonymous
      ? 'anonymous'
      : report.forwardSecrecy === false
        ? 'no_forward_secrecy'
        : null
    // A judgement needs both parts, or a found problem.
    if (problem || (report.anonymous === false && report.forwardSecrecy === true))
      add('tls_cipher', problem === 'anonymous' ? 'high' : 'medium', problem !== null, {
        problem,
        cipher: report.cipher,
      })
  }
  if (report.bits !== null) {
    const weak = report.curve ? report.bits < EC_MIN_BITS : report.bits < RSA_MIN_BITS
    add('tls_key', 'high', weak, { bits: report.bits, curve: report.curve })
  }
  const error = report.authorizationError
  add('tls_self_signed', 'high', error !== null && SELF_SIGNED.has(error), { error })
  add('tls_chain', 'high', error !== null && INCOMPLETE_CHAIN.has(error), { error })
  // Judged only when the authority's list or responder answered with a signature that checks.
  const revocation = report.revocation
  if (revocation)
    add('tls_revoked', 'critical', revocation.revoked, {
      source: revocation.source,
      revokedAt: revocation.revokedAt,
      reason: revocation.reason,
    })
  return run
}

/** The asset name of a TLS server: its host, with the port when it is not 443. */
export function tlsAsset(url: URL): string {
  return url.port && url.port !== '443' ? `${url.hostname}:${url.port}` : url.hostname
}
