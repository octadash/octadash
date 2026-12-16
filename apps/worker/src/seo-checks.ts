import type { FindingSeen, FindingSeverity } from '@octadash/db'
import type { CheckRun } from './security-checks'

/**
 * The SEO checks: what a product's own pages, robots.txt and sitemap tell
 * search engines. Parsing is plain text work (no HTML library in the worker
 * bundle); fetching lives in seo.ts. A check that could not be judged is
 * never in `ran`, so it never resolves a finding.
 */

/** Every check, for `ran` on a site that is not meant for search. */
export const SEO_CHECKS = [
  'not_for_search',
  'robots_error',
  'robots_blocks_all',
  'robots_missing',
  'noindex',
  'sitemap_missing',
  'sitemap_invalid',
  'sitemap_broken',
  'sitemap_redirects',
  'sitemap_noindex',
  'canonical_missing',
  'canonical_elsewhere',
  'title_missing',
  'title_length',
  'description_missing',
  'lang_missing',
  'open_graph_missing',
  'open_graph_image_broken',
  'structured_data_missing',
  'structured_data_invalid',
  'broken_links',
] as const
export type SeoCheck = (typeof SEO_CHECKS)[number]

/** Google shows about this many characters of a title. */
export const TITLE_MAX = 60
export const TITLE_MIN = 10

/** What robots.txt says to Google: its own group if it has one, else the `*` group. */
export interface RobotsRules {
  /** `Disallow: /` with nothing allowed back: no page may be crawled. */
  blocksAll: boolean
  /** Sitemap lines, absolute. */
  sitemaps: string[]
}

export function parseRobots(text: string, base: string): RobotsRules {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = []
  const sitemaps: string[] = []
  let current: (typeof groups)[number] | null = null
  let lastWasAgent = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line)
    if (!match) continue
    const field = (match[1] ?? '').toLowerCase()
    const value = (match[2] ?? '').trim()
    if (field === 'sitemap') {
      try {
        sitemaps.push(new URL(value, base).href)
      } catch {
        // Not an address: skipped.
      }
      continue
    }
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] }
        groups.push(current)
      }
      current.agents.push(value.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!current) continue
    if (field === 'disallow' || field === 'allow')
      current.rules.push({ allow: field === 'allow', path: value })
  }
  const pick = (agent: string) => groups.filter((g) => g.agents.includes(agent))
  const mine = pick('googlebot').length > 0 ? pick('googlebot') : pick('*')
  const rules = mine.flatMap((g) => g.rules)
  const blocksAll =
    rules.some((r) => !r.allow && (r.path === '/' || r.path === '/*')) &&
    !rules.some((r) => r.allow && r.path !== '' && r.path !== '/robots.txt')
  return { blocksAll, sitemaps: [...new Set(sitemaps)] }
}

/** The addresses a sitemap lists, and whether it is an index of other sitemaps. */
export interface SitemapRead {
  index: boolean
  locs: string[]
  /** False when it is neither a sitemap XML nor a list of addresses. */
  valid: boolean
}

export function parseSitemap(text: string): SitemapRead {
  const body = text.trim()
  if (/^<\?xml|<(urlset|sitemapindex)\b/i.test(body)) {
    const index = /<sitemapindex\b/i.test(body)
    const urlset = /<urlset\b/i.test(body)
    const locs = [...body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/gi)]
      .map((m) => decodeEntities(m[1] ?? '').trim())
      .filter((loc) => /^https?:\/\//i.test(loc))
    return { index, locs, valid: (index || urlset) && locs.length > 0 }
  }
  // A text sitemap: one address a line.
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const valid = lines.length > 0 && lines.every((l) => /^https?:\/\/\S+$/i.test(l))
  return { index: false, locs: valid ? lines : [], valid }
}

/** What a page's HTML says to search engines and to link previews. */
export interface PageMeta {
  lang: string | null
  title: string | null
  description: string | null
  /** `<meta name="robots">` and `<meta name="googlebot">`, joined. */
  robots: string
  canonical: string | null
  openGraph: { title: string | null; image: string | null }
  /** The text of each JSON-LD block. */
  jsonLd: string[]
  /** Links to pages of the same site, absolute, without the fragment. */
  links: string[]
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

/** The attributes of one tag, names in lower case, values decoded. */
export function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>()
  const inner = tag.replace(/^<\s*[a-z0-9-]+/i, '').replace(/\/?>$/, '')
  for (const m of inner.matchAll(
    /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  )) {
    const name = (m[1] ?? '').toLowerCase()
    if (!found.has(name)) found.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return found
}

export function parsePage(html: string, pageUrl: string): PageMeta {
  const jsonLd: string[] = []
  // Scripts and styles first: their text can hold anything that looks like a tag.
  let rest = html.replace(/<!--[\s\S]*?-->/g, '')
  rest = rest.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
    (_whole, attrs: string, text: string) => {
      if (/application\/ld\+json/i.test(attrs)) jsonLd.push(text.trim())
      return ''
    },
  )
  rest = rest.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')

  const tags = (name: string) =>
    [...rest.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attributes(m[0]))
  const metas = tags('meta')
  const meta = (key: 'name' | 'property', value: string) => {
    const found = metas.find((a) => a.get(key)?.toLowerCase() === value)
    const content = found?.get('content')?.trim()
    return content ? content : null
  }
  const robots = metas
    .filter((a) => ['robots', 'googlebot'].includes(a.get('name')?.toLowerCase() ?? ''))
    .map((a) => a.get('content') ?? '')
    .join(', ')

  const absolute = (href: string | undefined) => {
    if (!href) return null
    try {
      return new URL(href.trim(), pageUrl)
    } catch {
      return null
    }
  }
  const canonicalTag = tags('link').find((a) =>
    (a.get('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'),
  )
  const titleText = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(rest)?.[1]
  const title = titleText ? decodeEntities(titleText).replace(/\s+/g, ' ').trim() : ''
  const html0 = tags('html')[0]

  const origin = new URL(pageUrl).origin
  const links = new Set<string>()
  for (const a of tags('a')) {
    const href = a.get('href')?.trim() ?? ''
    if (!href || /^(#|mailto:|tel:|javascript:|data:|sms:)/i.test(href)) continue
    if ((a.get('rel') ?? '').toLowerCase().includes('nofollow')) continue
    const url = absolute(href)
    if (!url || url.origin !== origin || !/^https?:$/.test(url.protocol)) continue
    url.hash = ''
    links.add(url.href)
  }
  return {
    lang: html0?.get('lang')?.trim() || null,
    title: title || null,
    description: meta('name', 'description'),
    robots,
    canonical: absolute(canonicalTag?.get('href'))?.href ?? null,
    openGraph: {
      title: meta('property', 'og:title'),
      image: absolute(meta('property', 'og:image') ?? undefined)?.href ?? null,
    },
    jsonLd,
    links: [...links],
  }
}

/** A page says noindex, in a meta tag or the X-Robots-Tag header. */
export function saysNoindex(robots: string, header: string | null): boolean {
  const said = `${robots},${header ?? ''}`.toLowerCase()
  return /(^|[\s,:])(noindex|none)([\s,]|$)/.test(said)
}

/** The same page for a canonical: no fragment, no trailing slash, scheme and host in lower case. */
export function samePage(a: string, b: string): boolean {
  const norm = (value: string) => {
    try {
      const url = new URL(value)
      url.hash = ''
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`
    } catch {
      return value
    }
  }
  return norm(a) === norm(b)
}

/** Is every JSON-LD block JSON with a type? Returns the first problem. */
export function structuredDataProblem(blocks: string[]): string | null {
  for (const block of blocks) {
    let value: unknown
    try {
      value = JSON.parse(block)
    } catch {
      return 'json'
    }
    const items = Array.isArray(value)
      ? value
      : value &&
          typeof value === 'object' &&
          Array.isArray((value as { '@graph'?: unknown })['@graph'])
        ? ((value as { '@graph': unknown[] })['@graph'] ?? [])
        : [value]
    const typed = items.every(
      (item) => item && typeof item === 'object' && '@type' in (item as Record<string, unknown>),
    )
    if (!typed) return 'type'
  }
  return null
}

/** What the worker read of one site, for the checks to judge. */
export interface SiteRead {
  /** The monitor's address: every finding of the site is kept on it. */
  asset: string
  monitorId: string | null
  /** The page itself; null when it could not be read as HTML today. */
  page: { url: string; status: number; noindexHeader: string | null; meta: PageMeta } | null
  /** robots.txt; null when it could not be fetched (network, timeout). */
  robots: { status: number; rules: RobotsRules | null } | null
  /** The sitemap found, or null when none answered. */
  sitemap: { url: string; read: SitemapRead } | null
  /** Whether looking for a sitemap could run at all. */
  sitemapLooked: boolean
  /** Pages of the sitemap read today (the first ones it lists). */
  sitemapPages: { url: string; status: number | null; redirected: boolean; noindex: boolean }[]
  /** Links of the page to the same site, and how they answered (null: no answer). */
  links: { url: string; status: number | null }[]
  /** The Open Graph image, and how it answered. */
  openGraphImage: { url: string; status: number | null } | null
}

const MAX_LISTED = 10

/**
 * The findings of one site. A site that tells search engines to stay out on
 * purpose (an app behind a login: noindex or robots.txt shut, and no sitemap)
 * gets one low finding and nothing else; a site meant to be found that does
 * the same gets a critical one.
 */
export function seoFindings(site: SiteRead): CheckRun {
  const run: CheckRun = { ran: [], found: [] }
  const add = (
    check: SeoCheck,
    severity: FindingSeverity,
    problem: boolean,
    detail: Record<string, unknown> = {},
  ) => {
    run.ran.push({ check, asset: site.asset })
    if (problem) {
      const seen: FindingSeen = { check, asset: site.asset, severity, monitorId: site.monitorId }
      seen.detail = detail
      run.found.push(seen)
    }
  }
  const page = site.page
  const noindex = page ? saysNoindex(page.meta.robots, page.noindexHeader) : null
  const robotsShut = site.robots?.status === 200 && !!site.robots.rules?.blocksAll
  const hasSitemap = !!site.sitemap?.read.valid
  // Not judged today: neither the page nor robots.txt answered.
  if (noindex === null && !site.robots) return run
  const meantForSearch = hasSitemap || (!noindex && !robotsShut)
  if (!meantForSearch) {
    add('not_for_search', 'low', true, { noindex: !!noindex, robots: robotsShut })
    // The other checks are about a site meant to be found: none applies.
    for (const check of SEO_CHECKS) if (check !== 'not_for_search') add(check, 'low', false)
    return run
  }
  add('not_for_search', 'low', false)

  if (site.robots) {
    const status = site.robots.status
    add('robots_error', 'critical', status >= 500 || status === 429, { status })
    add('robots_blocks_all', 'critical', robotsShut)
    add('robots_missing', 'low', status === 404 || status === 410)
  }
  if (noindex !== null) add('noindex', 'critical', noindex, { header: page?.noindexHeader ?? null })

  if (site.sitemapLooked) {
    add('sitemap_missing', 'medium', !site.sitemap)
    if (site.sitemap)
      add('sitemap_invalid', 'medium', !site.sitemap.read.valid, { url: site.sitemap.url })
  }
  if (site.sitemapPages.length > 0) {
    const broken = site.sitemapPages.filter((p) => p.status === null || p.status >= 400)
    add('sitemap_broken', 'medium', broken.length > 0, {
      count: broken.length,
      read: site.sitemapPages.length,
      pages: broken.slice(0, MAX_LISTED).map((p) => ({ url: p.url, status: p.status })),
    })
    const moved = site.sitemapPages.filter(
      (p) => p.redirected && p.status !== null && p.status < 400,
    )
    add('sitemap_redirects', 'low', moved.length > 0, {
      count: moved.length,
      pages: moved.slice(0, MAX_LISTED).map((p) => p.url),
    })
    const hidden = site.sitemapPages.filter((p) => p.noindex)
    add('sitemap_noindex', 'high', hidden.length > 0, {
      count: hidden.length,
      pages: hidden.slice(0, MAX_LISTED).map((p) => p.url),
    })
  }

  if (page && !noindex) {
    const m = page.meta
    add('canonical_missing', 'low', !m.canonical)
    if (m.canonical)
      add('canonical_elsewhere', 'medium', !samePage(m.canonical, page.url), {
        canonical: m.canonical,
      })
    add('title_missing', 'medium', !m.title)
    if (m.title) {
      const length = [...m.title].length
      add('title_length', 'low', length > TITLE_MAX || length < TITLE_MIN, {
        length,
        title: m.title,
      })
    }
    add('description_missing', 'low', !m.description)
    add('lang_missing', 'low', !m.lang)
    const missing = [
      ...(m.openGraph.title ? [] : ['og:title']),
      ...(m.openGraph.image ? [] : ['og:image']),
    ]
    add('open_graph_missing', 'low', missing.length > 0, { missing })
    if (site.openGraphImage)
      add(
        'open_graph_image_broken',
        'low',
        site.openGraphImage.status === null || site.openGraphImage.status >= 400,
        { url: site.openGraphImage.url, status: site.openGraphImage.status },
      )
    const problem = structuredDataProblem(m.jsonLd)
    add('structured_data_missing', 'low', m.jsonLd.length === 0)
    if (m.jsonLd.length > 0) add('structured_data_invalid', 'medium', problem !== null, { problem })
    if (site.links.length > 0) {
      const broken = site.links.filter((l) => l.status !== null && l.status >= 400)
      add('broken_links', 'medium', broken.length > 0, {
        count: broken.length,
        read: site.links.length,
        links: broken.slice(0, MAX_LISTED).map((l) => ({ url: l.url, status: l.status })),
      })
    }
  }
  return run
}
