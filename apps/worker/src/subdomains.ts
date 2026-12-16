import type { FindingSeverity } from '@octadash/db'
import { assertPublicUrl } from '@octadash/uptime/net'
import { type CheckRun, registeredDomain } from './security-checks'

type Fetch = typeof fetch

/** A name a DNS label can be, after "*." is taken off. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/

/**
 * The names found under a domain in certificate transparency logs, through
 * crt.sh: every certificate ever issued for a name of the domain is public,
 * so this lists the subdomains anyone can find, including old ones. Null when
 * crt.sh did not answer (it often is slow): the domain is read again later.
 */
export async function crtShHosts(
  domain: string,
  options: { fetch?: Fetch; timeoutMs?: number; retryAfterMs?: number } = {},
): Promise<string[] | null> {
  // crt.sh often answers 502 under load; one more try a moment later.
  const first = await readCrtSh(domain, options)
  if (first) return first
  await new Promise((resolve) => setTimeout(resolve, options.retryAfterMs ?? 5_000))
  return readCrtSh(domain, options)
}

async function readCrtSh(
  domain: string,
  options: { fetch?: Fetch; timeoutMs?: number },
): Promise<string[] | null> {
  const url = `https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&output=json`
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers: { accept: 'application/json', 'user-agent': 'Octadash security checks' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
    })
    if (!response.ok) return null
    const rows = (await response.json()) as { name_value?: string; not_after?: string }[]
    if (!Array.isArray(rows)) return null
    return hostsFromCertificates(domain, rows)
  } catch {
    return null
  }
}

/** The subdomains named in certificates, the most recent certificates first, each once. */
export function hostsFromCertificates(
  domain: string,
  rows: { name_value?: string; not_after?: string }[],
): string[] {
  const suffix = `.${domain.toLowerCase()}`
  const sorted = [...rows].sort((a, b) => (b.not_after ?? '').localeCompare(a.not_after ?? ''))
  const hosts = new Set<string>()
  for (const row of sorted) {
    for (const raw of (row.name_value ?? '').split('\n')) {
      const host = raw.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '')
      if (host.endsWith(suffix) && HOSTNAME.test(host)) hosts.add(host)
    }
  }
  return [...hosts]
}

/**
 * A provider a subdomain can point to with a CNAME, and how it answers for a
 * name nobody claims there anymore: the name does not exist (`nxdomain`), or
 * a page with this text. From can-i-take-over-xyz (EdOverflow), checked
 * 2026-12-16. `claimable`: listed as vulnerable there (anyone can claim the
 * name: critical); the others are "edge cases" (the provider asks for some
 * proof, sometimes: high).
 */
interface Provider {
  name: string
  cname: RegExp
  nxdomain?: boolean
  body?: RegExp
  header?: { name: string; value: RegExp }
  claimable: boolean
}

export const PROVIDERS: Provider[] = [
  {
    name: 'AWS S3',
    cname: /\.s3[.-][a-z0-9.-]*amazonaws\.com$|\.s3\.amazonaws\.com$/,
    body: /NoSuchBucket|The specified bucket does not exist/,
    claimable: true,
  },
  {
    name: 'AWS Elastic Beanstalk',
    cname: /\.elasticbeanstalk\.com$/,
    nxdomain: true,
    claimable: true,
  },
  {
    name: 'Microsoft Azure',
    cname:
      /\.(cloudapp\.net|cloudapp\.azure\.com|azurewebsites\.net|blob\.core\.windows\.net|azure-api\.net|azurehdinsight\.net|azureedge\.net|azurecontainer\.io|database\.windows\.net|azuredatalakestore\.net|search\.windows\.net|azurecr\.io|redis\.cache\.windows\.net|servicebus\.windows\.net|trafficmanager\.net|azurefd\.net|visualstudio\.com)$/,
    nxdomain: true,
    claimable: true,
  },
  {
    name: 'GitHub Pages',
    cname: /\.github\.io$/,
    body: /There isn't a GitHub Pages site here/,
    claimable: false,
  },
  {
    name: 'Heroku',
    cname: /\.(herokuapp\.com|herokudns\.com|herokussl\.com)$/,
    body: /no-such-app|No such app/,
    claimable: false,
  },
  {
    name: 'Vercel',
    cname: /(^|\.)vercel-dns\.com$|\.vercel\.app$|\.now\.sh$/,
    header: { name: 'x-vercel-error', value: /DEPLOYMENT_NOT_FOUND/ },
    claimable: false,
  },
  {
    name: 'Netlify',
    cname: /\.(netlify\.app|netlify\.com)$/,
    body: /Not Found - Request ID:/,
    claimable: false,
  },
  {
    name: 'Shopify',
    cname: /\.myshopify\.com$|^shops\.myshopify\.com$/,
    body: /Sorry, this shop is currently unavailable/,
    claimable: false,
  },
  {
    name: 'Webflow',
    cname: /(^|\.)proxy-ssl\.webflow\.com$|\.webflow\.io$/,
    body: /The page you are looking for doesn.t exist or has been moved/,
    claimable: false,
  },
  {
    name: 'Tumblr',
    cname: /(^|\.)domains\.tumblr\.com$/,
    body: /Whatever you were looking for doesn.t currently exist at this address/,
    claimable: false,
  },
  { name: 'Bitbucket', cname: /\.bitbucket\.io$/, body: /Repository not found/, claimable: true },
  { name: 'Surge.sh', cname: /(^|\.)surge\.sh$/, body: /project not found/, claimable: true },
  {
    name: 'Pantheon',
    cname: /\.pantheonsite\.io$/,
    body: /404 error unknown site!/,
    claimable: true,
  },
  {
    name: 'Ghost',
    cname: /\.ghost\.io$/,
    body: /Site unavailable\.|Failed to resolve DNS path for this host/,
    claimable: true,
  },
  {
    name: 'Help Scout',
    cname: /\.helpscoutdocs\.com$/,
    body: /No settings were found for this company:/,
    claimable: true,
  },
  {
    name: 'ReadMe',
    cname: /\.readme\.io$/,
    body: /The creators of this project are still working on making everything perfect!/,
    claimable: true,
  },
  {
    name: 'WordPress.com',
    cname: /\.wordpress\.com$/,
    body: /Do you want to register .*\.wordpress\.com\?/,
    claimable: true,
  },
  { name: 'Strikingly', cname: /\.strikinglydns\.com$/, body: /PAGE NOT FOUND\./, claimable: true },
  {
    name: 'UptimeRobot',
    cname: /(^|\.)stats\.uptimerobot\.com$/,
    body: /page not found/i,
    claimable: true,
  },
  { name: 'Ngrok', cname: /\.ngrok\.io$/, body: /Tunnel .*\.ngrok\.io not found/, claimable: true },
  { name: 'Discourse', cname: /\.trydiscourse\.com$/, nxdomain: true, claimable: true },
]

export interface CnameResolver {
  resolveCname(name: string): Promise<string[]>
  resolve4(name: string): Promise<string[]>
}

/** DNS answers that mean "no such record". */
const MISSING = new Set(['ENOTFOUND', 'ENODATA', 'NOTFOUND', 'NODATA'])

type Lookup<T> = { ok: true; value: T } | { ok: false; missing: boolean; nxdomain: boolean }

async function dns<T>(run: () => Promise<T>): Promise<Lookup<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (err) {
    const code = (err as { code?: string }).code ?? ''
    return {
      ok: false,
      missing: MISSING.has(code),
      nxdomain: code === 'ENOTFOUND' || code === 'NOTFOUND',
    }
  }
}

/** What a page answered, read to the first 64 KB. */
export interface PageAnswer {
  status: number
  headers: Headers
  body: string
}

export type PageReader = (url: string) => Promise<PageAnswer | null>

/** Reads a page for its fingerprint, through the same private-address check as the monitors. */
export function createPageReader(
  options: { allowPrivate?: boolean; fetch?: Fetch } = {},
): PageReader {
  const doFetch = options.fetch ?? fetch
  return async (target) => {
    try {
      const url = new URL(target)
      await assertPublicUrl(url, options.allowPrivate ?? false)
      const response = await doFetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: { 'user-agent': 'Octadash security checks', accept: 'text/html,*/*' },
      })
      const reader = response.body?.getReader()
      let body = ''
      if (reader) {
        const decoder = new TextDecoder()
        while (body.length < 65_536) {
          const { done, value } = await reader.read()
          if (done) break
          body += decoder.decode(value, { stream: true })
        }
        await reader.cancel().catch(() => {})
      }
      return { status: response.status, headers: response.headers, body }
    } catch {
      return null
    }
  }
}

export interface OrphanVerdict {
  /** False when DNS or the page failed: nothing is judged today. */
  ran: boolean
  orphan: { provider: string | null; target: string; severity: FindingSeverity } | null
}

/**
 * Whether a subdomain points, through a CNAME, to a provider's resource that
 * no longer exists: whoever creates that resource there serves pages (and
 * reads cookies) under your domain. A CNAME to a name that does not exist at
 * all, on a domain nobody holds, is one too: whoever registers that domain
 * takes the subdomain.
 */
export async function orphanVerdict(
  host: string,
  resolver: CnameResolver,
  readPage: PageReader,
): Promise<OrphanVerdict> {
  const chain: string[] = []
  let name = host
  for (let hop = 0; hop < 4; hop++) {
    const answer = await dns(() => resolver.resolveCname(name))
    if (!answer.ok) {
      if (!answer.missing) return { ran: false, orphan: null }
      break
    }
    const target = answer.value[0]?.toLowerCase().replace(/\.$/, '')
    if (!target) break
    chain.push(target)
    name = target
  }
  if (chain.length === 0) return { ran: true, orphan: null }
  const last = chain[chain.length - 1] as string
  const provider = PROVIDERS.find((p) => chain.some((target) => p.cname.test(target)))
  const target = provider ? (chain.find((t) => provider.cname.test(t)) as string) : last
  const severity: FindingSeverity = provider?.claimable === false ? 'high' : 'critical'

  const exists = await dns(() => resolver.resolve4(last))
  if (!exists.ok && !exists.missing) return { ran: false, orphan: null }
  const gone = !exists.ok && exists.nxdomain
  if (gone) {
    if (provider) return { ran: true, orphan: { provider: provider.name, target, severity } }
    // An unknown target that does not exist is only claimable when its whole
    // domain is gone (expired or never registered): then anyone can buy it.
    const apex = registeredDomain(last)
    if (!apex) return { ran: true, orphan: null }
    const domain = await dns(() => resolver.resolve4(apex))
    if (!domain.ok && !domain.missing) return { ran: false, orphan: null }
    const unregistered = !domain.ok && domain.nxdomain
    return {
      ran: true,
      orphan: unregistered ? { provider: null, target: apex, severity: 'critical' } : null,
    }
  }
  if (!provider || provider.nxdomain) return { ran: true, orphan: null }
  const page = (await readPage(`https://${host}/`)) ?? (await readPage(`http://${host}/`))
  if (!page) return { ran: false, orphan: null }
  const matches =
    (provider.body?.test(page.body) ?? false) ||
    (provider.header
      ? provider.header.value.test(page.headers.get(provider.header.name) ?? '')
      : false)
  return { ran: true, orphan: matches ? { provider: provider.name, target, severity } : null }
}

/** The findings of one subdomain: an orphan, and "new, not assigned" when it showed up after the first read. */
export function subdomainFindings(
  host: string,
  options: { verdict: OrphanVerdict | null; unassignedNew: boolean | null },
): CheckRun {
  const run: CheckRun = { ran: [], found: [] }
  const { verdict, unassignedNew } = options
  if (verdict?.ran) {
    run.ran.push({ check: 'orphan_subdomain', asset: host })
    if (verdict.orphan)
      run.found.push({
        check: 'orphan_subdomain',
        asset: host,
        severity: verdict.orphan.severity,
        monitorId: null,
        detail: { provider: verdict.orphan.provider, target: verdict.orphan.target },
      })
  }
  if (unassignedNew !== null) {
    run.ran.push({ check: 'subdomain_new', asset: host })
    if (unassignedNew)
      run.found.push({ check: 'subdomain_new', asset: host, severity: 'medium', monitorId: null })
  }
  return run
}
