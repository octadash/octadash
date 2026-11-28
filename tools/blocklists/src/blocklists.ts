/**
 * Ad blockers block analytics by lists of rules: EasyList, EasyPrivacy, the
 * uBlock Origin filters, AdGuard's tracking list, Peter Lowe's list. Once a day
 * a GitHub Action in this repository reads them and checks the addresses every
 * Octadash install's page script uses: the neutral source paths, the old
 * paths, the compatible APIs, on an ingest, a subdomain or a proxied path. A
 * rule that matches opens an issue, and the fix reaches everyone in a release.
 * No install downloads the lists.
 *
 * The matcher follows the Adblock Plus syntax closely enough to answer "would
 * this request be blocked": `||host^`, `|start`, `end|`, `*`, `^`, `/regex/`,
 * `@@` exceptions, and the options that narrow a rule to other sites or to
 * other kinds of request (an image rule does not block a script). Cosmetic
 * rules (`##`) hide page elements and never block a request: skipped.
 */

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

export interface Target {
  url: string
  party: Party
  /** Blocked today on purpose or out of our hands, with why; reported only when it stops. */
  known?: string
}

const THIRD: Party = { third: true, strictThird: true }
const SUBDOMAIN: Party = { third: false, strictThird: true }
const SAME_HOST: Party = { third: false, strictThird: false }

/** Keys that stand for any source: the path prefix comes from the key, as in the panel. */
const SAMPLE_KEYS = ['oct_pk_sample_1', 'oct_pk_sample_2', 'oct_pk_sample_3']

/**
 * Every address an install's pages may call, on each kind of host: the
 * ingest as another site (by the names people give it, and the cloud's), a
 * subdomain of the product, and a path proxied on the product's own host.
 * Paths that PostHog or Sentry browser SDKs call on the ingest count too.
 */
export function targets(ingestHosts: string[]): Target[] {
  const prefixes = SAMPLE_KEYS.map(browserPrefix)
  const script = (root: string, party: Party): Target[] =>
    prefixes.flatMap((prefix) =>
      ['l.js', 'v', 'x'].map((path) => ({ url: `${root}/${prefix}/${path}`, party })),
    )
  const out: Target[] = []
  for (const host of ingestHosts) {
    const root = `https://${host}`
    out.push(...script(root, THIRD))
    for (const path of ['/o/v1/script.js', '/o/v1/events', '/o/v1/errors', '/api/1/envelope/'])
      out.push({ url: root + path, party: THIRD })
    for (const path of ['/e/', '/batch/', '/flags/?v=2', '/decide/?v=4'])
      out.push({ url: root + path, party: THIRD })
    out.push({
      url: `${root}/i/v0/e/`,
      party: THIRD,
      known:
        'EasyPrivacy blocks /i/v0/e/ (posthog-js) on every host: the docs say to use the Octadash script in the browser.',
    })
  }
  out.push(...script('https://e.pagebird.example', SUBDOMAIN))
  out.push(...script('https://pagebird.example/m', SAME_HOST))
  return out
}

export interface Found {
  list: string
  rule: string
  url: string
  known?: string
}

export interface CheckResult {
  /** What some list blocks. */
  found: Found[]
  /** Lists that could not be read this time. */
  failed: string[]
}

/** Reads each list, one at a time so only one is in memory, and checks every target. */
export async function checkAll(
  list: Target[],
  options: { fetch?: typeof fetch; lists?: Blocklist[] } = {},
): Promise<CheckResult> {
  const found: Found[] = []
  const failed: string[] = []
  for (const blocklist of options.lists ?? BLOCKLISTS) {
    let parsed: ParsedList
    try {
      parsed = parseList(await fetchList(blocklist, options.fetch))
    } catch {
      failed.push(blocklist.name)
      continue
    }
    for (const target of list) {
      const rule = blockedBy(parsed, target.url, target.party)
      if (rule) found.push({ list: blocklist.name, rule, url: target.url, known: target.known })
    }
  }
  return { found, failed }
}
