import { fetchPage, type PageRead } from '@octadash/uptime'
import {
  type PageMeta,
  parsePage,
  parseRobots,
  parseSitemap,
  type RobotsRules,
  type SitemapRead,
  type SiteRead,
  saysNoindex,
} from './seo-checks'

/** Pages of a sitemap read each day: its first ones, so the same pages are judged daily. */
export const SITEMAP_PAGES = 10
/** Links of a page read each day, the first ones of the page. */
export const PAGE_LINKS = 25
/** Child sitemaps of an index read to find pages. */
const CHILD_SITEMAPS = 2

export type ReadPage = (url: string, maxBytes?: number) => Promise<PageRead>

export function pageReader(options: { allowPrivate?: boolean; fetch?: typeof fetch }): ReadPage {
  return (url, maxBytes) =>
    fetchPage(url, {
      allowPrivate: options.allowPrivate,
      fetch: options.fetch,
      timeoutMs: 12_000,
      maxBytes,
    })
}

/** Runs `work` over `items` with at most `size` at a time, in order. */
async function inGroups<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size)
    out.push(...(await Promise.all(items.slice(i, i + size).map(work))))
  return out
}

const isHtml = (read: PageRead) =>
  (read.headers.get('content-type') ?? 'text/html').toLowerCase().includes('html')

/** What a site's root says once per run: robots.txt and the sitemap, shared by its monitors. */
export interface OriginRead {
  robots: { status: number; rules: RobotsRules | null } | null
  sitemap: { url: string; read: SitemapRead } | null
  sitemapLooked: boolean
  /** The pages the sitemap lists, children of an index included, up to a few hundred. */
  locs: string[]
}

export async function readOrigin(origin: string, read: ReadPage): Promise<OriginRead> {
  let robots: OriginRead['robots'] = null
  try {
    const answer = await read(`${origin}/robots.txt`, 131_072)
    robots = {
      status: answer.status,
      rules: answer.status === 200 ? parseRobots(answer.body, `${origin}/`) : null,
    }
  } catch {
    robots = null
  }
  const candidates = robots?.rules?.sitemaps.length
    ? robots.rules.sitemaps
    : [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`]
  let sitemap: OriginRead['sitemap'] = null
  let looked = false
  for (const url of candidates.slice(0, 3)) {
    try {
      const answer = await read(url, 1_048_576)
      looked = true
      if (answer.status !== 200) continue
      sitemap = { url, read: parseSitemap(answer.body) }
      break
    } catch {
      // No answer from this one: the next, or not judged.
    }
  }
  let locs = sitemap?.read.valid ? sitemap.read.locs : []
  if (sitemap?.read.index) {
    const children = await inGroups(locs.slice(0, CHILD_SITEMAPS), 2, async (url) => {
      try {
        const answer = await read(url, 1_048_576)
        return answer.status === 200 ? parseSitemap(answer.body).locs : []
      } catch {
        return []
      }
    })
    locs = children.flat()
  }
  return { robots, sitemap, sitemapLooked: looked, locs: locs.slice(0, 500) }
}

/** How one address answered, for broken links and sitemap pages: never throws. */
async function answerOf(read: ReadPage, url: string, maxBytes: number) {
  try {
    return await read(url, maxBytes)
  } catch {
    return null
  }
}

/**
 * Reads one monitored page and what the SEO checks need around it: robots.txt
 * and the sitemap of its site (read once per site), the first pages of the
 * sitemap, the page's own links and its Open Graph image.
 */
export async function readSite(
  monitor: { id: string; url: string },
  origins: Map<string, Promise<OriginRead>>,
  read: ReadPage,
): Promise<SiteRead> {
  const url = new URL(monitor.url)
  let origin = origins.get(url.origin)
  if (!origin) {
    origin = readOrigin(url.origin, read)
    origins.set(url.origin, origin)
  }
  const pageAnswer = await answerOf(read, monitor.url, 524_288)
  let page: SiteRead['page'] = null
  if (pageAnswer && pageAnswer.status < 400 && isHtml(pageAnswer)) {
    const meta: PageMeta = parsePage(pageAnswer.body, pageAnswer.url)
    page = {
      url: pageAnswer.url,
      status: pageAnswer.status,
      noindexHeader: pageAnswer.headers.get('x-robots-tag'),
      meta,
    }
  }
  const root = await origin
  const sitemapPages = await inGroups(root.locs.slice(0, SITEMAP_PAGES), 4, async (loc) => {
    const answer = await answerOf(read, loc, 131_072)
    if (!answer) return { url: loc, status: null, redirected: false, noindex: false }
    const meta = isHtml(answer) ? parsePage(answer.body, answer.url) : null
    return {
      url: loc,
      status: answer.status,
      redirected: answer.redirects.length > 0,
      noindex:
        answer.status < 400 && saysNoindex(meta?.robots ?? '', answer.headers.get('x-robots-tag')),
    }
  })
  const links = page
    ? await inGroups(page.meta.links.slice(0, PAGE_LINKS), 4, async (link) => {
        const answer = await answerOf(read, link, 1024)
        return { url: link, status: answer?.status ?? null }
      })
    : []
  const image = page?.meta.openGraph.image
  const openGraphImage = image
    ? { url: image, status: (await answerOf(read, image, 1024))?.status ?? null }
    : null
  return {
    asset: monitor.url,
    monitorId: monitor.id,
    page,
    robots: root.robots,
    sitemap: root.sitemap,
    sitemapLooked: root.sitemapLooked,
    sitemapPages,
    links,
    openGraphImage,
  }
}
