/**
 * Ad blockers block analytics by lists of rules: EasyList, EasyPrivacy, the
 * uBlock Origin filters, AdGuard's tracking list, Peter Lowe's list. Once a day
 * the worker reads them and checks the addresses each product's page script
 * uses (the ingest's, or the product's own, and the source's path). A rule
 * that matches opens an emergency on the product, before the numbers fall.
 *
 * The matcher follows the Adblock Plus syntax closely enough to answer "would
 * this request be blocked": `||host^`, `|start`, `end|`, `*`, `^`, `/regex/`,
 * `@@` exceptions, and the options that narrow a rule to other sites or to
 * other kinds of request (an image rule does not block a script). Cosmetic
 * rules (`##`) hide page elements and never block a request: skipped.
 */

import { hasPageScript } from '@octadash/db'
import { browserPrefix } from '@octadash/snippets'

export interface Blocklist {
  id: string
  name: string
  url: string
}

export const BLOCKLISTS: Blocklist[] = [
  { id: 'easylist', name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
  { id: 'easyprivacy', name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt' },
  {
    id: 'ublock',
    name: 'uBlock filters',
    url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt',
  },
  {
    id: 'ublock-privacy',
    name: 'uBlock filters: Privacy',
    url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
  },
  {
    id: 'adguard-tracking',
    name: 'AdGuard Tracking Protection',
    url: 'https://filters.adtidy.org/extension/ublock/filters/3.txt',
  },
  {
    id: 'peter-lowe',
    name: "Peter Lowe's list",
    url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
  },
]

/** The largest list read, in bytes (AdGuard's is about 16 MB). */
export const MAX_LIST_BYTES = 40 * 1024 * 1024

/** Whose request it is, seen from the page: the ingest is a third party, the product's own domain is not. */
export interface Party {
  /** Another site (eTLD+1) than the page: the ingest's address. */
  third: boolean
  /** Another host name than the page: also a subdomain of the product. */
  strictThird: boolean
}

interface Rule {
  raw: string
  /** Party options of the rule; unset means any. */
  third?: boolean
  strictThird?: boolean
  /** The longest plain piece of the pattern, lower case: a cheap test before the regex. */
  token: string
  source: string
  regex?: RegExp | null
}

export interface ParsedList {
  block: Rule[]
  allow: Rule[]
}

/** Options that change a response instead of blocking it, or switch another rule off. */
const NOT_BLOCKING = new Set([
  'badfilter',
  'removeparam',
  'queryprune',
  'csp',
  'redirect-rule',
  'permissions',
  'header',
  'removeheader',
  'replace',
  'cookie',
  'urltransform',
  'uritransform',
  'urlskip',
  'jsonprune',
  'hls',
  'elemhide',
  'generichide',
  'specifichide',
  'ehide',
  'ghide',
  'shide',
  'content',
  'genericblock',
  'document',
  'doc',
  'popup',
  'popunder',
  // Only when DNS already answers with that address (a blocked host).
  'ipaddress',
])

/**
 * Request types the page script makes: the script itself, then its data with
 * fetch. Not `ping`: EasyPrivacy blocks every third-party beacon, so the
 * script sends with fetch and keeps sendBeacon for browsers without it.
 */
const OUR_TYPES = new Set(['script', 'xmlhttprequest', 'xhr', 'other', 'all'])
const TYPES = new Set([
  ...OUR_TYPES,
  'image',
  'stylesheet',
  'css',
  'object',
  'subdocument',
  'frame',
  'font',
  'media',
  'websocket',
  'webrtc',
  'object-subrequest',
  'inline-script',
  'inline-font',
  'document',
  'doc',
  'popup',
  'ping',
  'beacon',
])

function splitOptions(line: string): { pattern: string; options: string[] } {
  // A regex rule keeps its own `$`: options start after the closing slash.
  if (line.startsWith('/')) {
    const end = line.lastIndexOf('/')
    if (end > 0) {
      const rest = line.slice(end + 1)
      if (rest === '') return { pattern: line, options: [] }
      if (rest.startsWith('$'))
        return { pattern: line.slice(0, end + 1), options: rest.slice(1).split(',') }
    }
  }
  const at = line.lastIndexOf('$')
  if (at <= 0) return { pattern: line, options: [] }
  return { pattern: line.slice(0, at), options: line.slice(at + 1).split(',') }
}

/**
 * The party the options ask for, or null when they keep the rule from blocking
 * the script's requests on any site.
 */
function appliesToUs(options: string[]): Pick<Rule, 'third' | 'strictThird'> | null {
  let positiveType = false
  let ourType = false
  const party: Pick<Rule, 'third' | 'strictThird'> = {}
  for (const raw of options) {
    const option = raw.trim().toLowerCase()
    const [name = '', value = ''] = option.split('=')
    if (name === 'third-party' || name === '3p') party.third = true
    else if (name === '~third-party' || name === 'first-party' || name === '1p' || name === '~3p')
      party.third = false
    else if (name === 'strict3p') party.strictThird = true
    else if (name === 'strict1p') party.strictThird = false
    if (NOT_BLOCKING.has(name.replace(/^~/, ''))) return null
    if (name === 'domain' || name === 'from') {
      // Only on the sites listed: a rule for someone else's site.
      const domains = value.split('|').filter(Boolean)
      if (domains.length > 0 && domains.some((d) => !d.startsWith('~'))) return null
    }
    if (TYPES.has(name)) {
      positiveType = true
      if (OUR_TYPES.has(name)) ourType = true
    }
  }
  return !positiveType || ourType ? party : null
}

function longestToken(pattern: string): string {
  let best = ''
  for (const piece of pattern.toLowerCase().split(/[^a-z0-9%_-]+/)) {
    if (piece.length > best.length) best = piece
  }
  return best.length >= 3 ? best : ''
}

/** Reads a list in the Adblock Plus syntax. Lines that cannot block a request are left out. */
export function parseList(text: string): ParsedList {
  const block: Rule[] = []
  const allow: Rule[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('#')) continue
    if (/#[@?$%]?#|#\+js|\$\$/.test(line)) continue
    const exception = line.startsWith('@@')
    if (exception) line = line.slice(2)
    const { pattern, options } = splitOptions(line)
    const party = pattern ? appliesToUs(options) : null
    if (!party) continue
    const isRegex = pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')
    const rule: Rule = {
      ...party,
      raw: rawLine.trim(),
      token: isRegex ? '' : longestToken(pattern.replace(/^\|\|?/, '')),
      source: pattern,
    }
    ;(exception ? allow : block).push(rule)
  }
  return { block, allow }
}

/** The regex of an Adblock Plus pattern. Null when it cannot be read. */
export function patternRegex(pattern: string): RegExp | null {
  if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
    try {
      return new RegExp(pattern.slice(1, -1), 'i')
    } catch {
      return null
    }
  }
  let body = pattern
  let prefix = ''
  let suffix = ''
  if (body.startsWith('||')) {
    prefix = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?'
    body = body.slice(2)
  } else if (body.startsWith('|')) {
    prefix = '^'
    body = body.slice(1)
  }
  if (body.endsWith('|')) {
    suffix = '$'
    body = body.slice(0, -1)
  }
  const source = body
    .replace(/[.+?${}()[\]\\/]/g, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\^/g, '(?:[^\\w.%-]|$)')
  try {
    return new RegExp(`${prefix}${source}${suffix}`, 'i')
  } catch {
    return null
  }
}

function matches(rule: Rule, url: string, party: Party): boolean {
  if (rule.third !== undefined && rule.third !== party.third) return false
  if (rule.strictThird !== undefined && rule.strictThird !== party.strictThird) return false
  if (rule.token && !url.includes(rule.token)) return false
  if (rule.regex === undefined) rule.regex = patternRegex(rule.source)
  return rule.regex?.test(url) ?? false
}

/** The rule of the list that blocks the address, or null (none, or an exception lets it through). */
export function blockedBy(list: ParsedList, url: string, party: Party): string | null {
  const lower = url.toLowerCase()
  const hit = list.block.find((rule) => matches(rule, lower, party))
  if (!hit) return null
  if (list.allow.some((rule) => matches(rule, lower, party))) return null
  return hit.raw
}

export interface Listed {
  list: string
  rule: string
  url: string
}

/** Every address a list blocks, with the list and the rule. */
export function findListed(
  lists: { list: Blocklist; parsed: ParsedList }[],
  urls: { url: string; party: Party }[],
): Listed[] {
  const found: Listed[] = []
  for (const { url, party } of urls) {
    for (const { list, parsed } of lists) {
      const rule = blockedBy(parsed, url, party)
      if (rule) found.push({ list: list.name, rule, url })
    }
  }
  return found
}

/** Downloads one list. Throws when it fails or is too big. */
export async function fetchList(list: Blocklist, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(list.url, {
    signal: AbortSignal.timeout(60_000),
    headers: { 'user-agent': 'Octadash blocklist check' },
  })
  if (!response.ok) throw new Error(`${list.name}: HTTP ${response.status}`)
  const size = Number(response.headers.get('content-length') ?? 0)
  if (size > MAX_LIST_BYTES) throw new Error(`${list.name}: ${size} bytes`)
  const text = await response.text()
  if (text.length > MAX_LIST_BYTES) throw new Error(`${list.name}: too big`)
  return text
}

/** A product's page script, as the worker reads it: where it loads from and its sources' keys. */
export interface ProductScript {
  /** The ingest's public address, or null when the worker does not know it. */
  ingestUrl: string | null
  /** The product's own address (`https://e.pagebird.com`, `https://pagebird.com/m`), or null. */
  browserAddress: string | null
  /** Path prefix of each source with a page script (`browserPrefix` of its key). */
  prefixes: string[]
  /** The ingest id, when a source sends errors with the Sentry browser SDK. */
  sentryId: string | null
}

const INGEST: Party = { third: true, strictThird: true }
const SUBDOMAIN: Party = { third: false, strictThird: true }
const SAME_HOST: Party = { third: false, strictThird: false }

/**
 * The addresses a product's pages call, with whose they are. The ingest is
 * another site. An own address with a path (`/m`) is the product's own host;
 * one without is a subdomain of it. Through the ingest, the old paths
 * (`/o/v1/script.js`) count too: snippets copied before the neutral paths
 * still use them.
 */
export function scriptUrls(product: ProductScript): { url: string; party: Party }[] {
  const out: { url: string; party: Party }[] = []
  const add = (base: string, party: Party) => {
    const root = base.replace(/\/+$/, '')
    for (const prefix of product.prefixes) {
      for (const path of ['l.js', 'v', 'x']) out.push({ url: `${root}/${prefix}/${path}`, party })
    }
  }
  if (product.browserAddress) {
    const own = new URL(product.browserAddress)
    add(product.browserAddress, own.pathname.replace(/\/+$/, '') ? SAME_HOST : SUBDOMAIN)
  }
  if (product.ingestUrl) {
    if (!product.browserAddress) add(product.ingestUrl, INGEST)
    const root = product.ingestUrl.replace(/\/+$/, '')
    if (product.prefixes.length > 0 && !product.browserAddress) {
      out.push({ url: `${root}/o/v1/script.js`, party: INGEST })
      out.push({ url: `${root}/o/v1/events`, party: INGEST })
    }
    if (product.sentryId)
      out.push({ url: `${root}/api/${product.sentryId}/envelope/`, party: INGEST })
  }
  return out
}

/**
 * The same addresses as a blocker that follows CNAME records sees them
 * (uBlock Origin on Firefox): a subdomain that points at the ingest is read as
 * the ingest. Cloudflare's proxy hides the record, so nothing is added then.
 */
export function uncloaked(
  urls: { url: string; party: Party }[],
  host: string,
  canonical: string,
): { url: string; party: Party }[] {
  return urls
    .filter(({ url }) => new URL(url).hostname === host)
    .map(({ url }) => {
      const u = new URL(url)
      u.hostname = canonical
      return { url: u.href, party: INGEST }
    })
}

/** One product to check: its organization and its page script. */
export interface CheckedProduct extends ProductScript {
  orgId: string
  projectId: string
}

/** Sources as the database lists them, one row each. */
export interface SourceRow {
  org_id: string
  project_id: string
  platform: string
  areas: string[]
  ingest_id: string
  browser_address: string | null
  public_key: string | null
}

/** The products whose pages load something from Octadash, each with what it loads. */
export function productsToCheck(rows: SourceRow[], ingestUrl: string | null): CheckedProduct[] {
  const byId = new Map<string, CheckedProduct>()
  for (const row of rows) {
    const script = row.public_key !== null && hasPageScript(row.platform, row.areas)
    const sentry = BROWSER_SENTRY.includes(row.platform) && row.areas.includes('errors')
    if (!script && !sentry) continue
    let product = byId.get(row.project_id)
    if (!product) {
      product = {
        orgId: row.org_id,
        projectId: row.project_id,
        ingestUrl,
        browserAddress: row.browser_address,
        prefixes: [],
        sentryId: null,
      }
      byId.set(row.project_id, product)
    }
    if (script && row.public_key) product.prefixes.push(browserPrefix(row.public_key))
    if (sentry) product.sentryId = row.ingest_id
  }
  return [...byId.values()]
}

/** Platforms whose Errors code is the Sentry SDK in the browser. */
const BROWSER_SENTRY = ['nextjs', 'react']

export interface BlocklistResult {
  /** What each product has on a list, by product id. Products with nothing are left out. */
  hits: Map<string, Listed[]>
  /** Lists that could not be read this time: nothing closes on their silence. */
  failed: string[]
}

/**
 * Reads each list, one at a time so only one is in memory, and checks every
 * product's addresses against it. A list that fails is skipped and named.
 */
export async function checkBlocklists(
  products: CheckedProduct[],
  options: {
    fetch?: typeof fetch
    resolveCname?: (host: string) => Promise<string[]>
    lists?: Blocklist[]
  } = {},
): Promise<BlocklistResult> {
  const targets = new Map<string, { url: string; party: Party }[]>()
  for (const product of products) {
    const urls = scriptUrls(product)
    if (product.browserAddress && options.resolveCname) {
      const host = new URL(product.browserAddress).hostname
      const canonical = await options
        .resolveCname(host)
        .then((names) => names[0] ?? null)
        .catch(() => null)
      if (canonical && canonical !== host) urls.push(...uncloaked(urls, host, canonical))
    }
    if (urls.length > 0) targets.set(product.projectId, urls)
  }
  const hits = new Map<string, Listed[]>()
  const failed: string[] = []
  if (targets.size === 0) return { hits, failed }
  for (const list of options.lists ?? BLOCKLISTS) {
    let parsed: ParsedList
    try {
      parsed = parseList(await fetchList(list, options.fetch))
    } catch {
      failed.push(list.name)
      continue
    }
    for (const [projectId, urls] of targets) {
      const found = findListed([{ list, parsed }], urls)
      if (found.length > 0) hits.set(projectId, [...(hits.get(projectId) ?? []), ...found])
    }
  }
  return { hits, failed }
}
