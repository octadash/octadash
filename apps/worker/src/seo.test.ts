import type { PageRead } from '@octadash/uptime'
import { describe, expect, it } from 'vitest'
import { type OriginRead, type ReadPage, readSite } from './seo'
import { seoFindings } from './seo-checks'

const site = 'https://shop.example.com'

/** A fake web: each address answers a status and a body; unknown ones are 404. */
function web(
  pages: Record<string, { status?: number; body?: string; type?: string; to?: string }>,
) {
  const asked: string[] = []
  const read: ReadPage = async (url) => {
    asked.push(url)
    const page = pages[url]
    if (page?.status === -1) throw new Error('timeout')
    const answer: PageRead = {
      url: page?.to ?? url,
      status: page?.status ?? (page ? 200 : 404),
      headers: new Headers({ 'content-type': page?.type ?? 'text/html' }),
      body: page?.body ?? '',
      redirects: page?.to ? [page.to] : [],
    }
    return answer
  }
  return { read, asked }
}

const home = `<html lang="en"><head><title>A shop that sells good things</title>
<meta name="description" content="Good things"><link rel="canonical" href="${site}/">
<meta property="og:title" content="Shop"><meta property="og:image" content="/og.png">
<script type="application/ld+json">{"@type":"WebSite"}</script></head>
<body><a href="/pricing">Pricing</a><a href="/old">Old</a></body></html>`

describe('readSite', () => {
  it('reads robots.txt, the sitemap index, its pages, links and the image', async () => {
    const { read, asked } = web({
      [`${site}/`]: { body: home },
      [`${site}/robots.txt`]: {
        type: 'text/plain',
        body: `User-agent: *\nAllow: /\nSitemap: ${site}/sitemap-index.xml`,
      },
      [`${site}/sitemap-index.xml`]: {
        type: 'application/xml',
        body: `<sitemapindex><sitemap><loc>${site}/pages.xml</loc></sitemap></sitemapindex>`,
      },
      [`${site}/pages.xml`]: {
        type: 'application/xml',
        body: `<urlset><url><loc>${site}/</loc></url><url><loc>${site}/hidden</loc></url><url><loc>${site}/moved</loc></url></urlset>`,
      },
      [`${site}/hidden`]: { body: '<meta name="robots" content="noindex">' },
      [`${site}/moved`]: { to: `${site}/new` },
      [`${site}/pricing`]: {},
      [`${site}/og.png`]: { type: 'image/png' },
    })
    const origins = new Map<string, Promise<OriginRead>>()
    const read1 = await readSite({ id: 'm1', url: `${site}/` }, origins, read)
    expect(read1.sitemap?.url).toBe(`${site}/sitemap-index.xml`)
    expect(read1.sitemapPages).toEqual([
      { url: `${site}/`, status: 200, redirected: false, noindex: false },
      { url: `${site}/hidden`, status: 200, redirected: false, noindex: true },
      { url: `${site}/moved`, status: 200, redirected: true, noindex: false },
    ])
    expect(read1.links).toEqual([
      { url: `${site}/pricing`, status: 200 },
      { url: `${site}/old`, status: 404 },
    ])
    expect(read1.openGraphImage).toEqual({ url: `${site}/og.png`, status: 200 })
    const found = seoFindings(read1).found.map((f) => f.check)
    expect(found).toEqual(['sitemap_redirects', 'sitemap_noindex', 'broken_links'])

    // A second page of the same site reads robots.txt and the sitemap once.
    await readSite({ id: 'm2', url: `${site}/pricing` }, origins, read)
    expect(asked.filter((u) => u.endsWith('/robots.txt'))).toHaveLength(1)
  })

  it('looks for /sitemap.xml when robots.txt names none, and judges an API page as no page', async () => {
    const { read } = web({
      [`${site}/`]: { body: '{}', type: 'application/json' },
      [`${site}/robots.txt`]: { status: -1 },
    })
    const result = await readSite({ id: 'm1', url: `${site}/` }, new Map(), read)
    expect(result.page).toBeNull()
    expect(result.robots).toBeNull()
    expect(result.sitemap).toBeNull()
    expect(result.sitemapLooked).toBe(true)
    expect(seoFindings(result)).toEqual({ ran: [], found: [] })
  })
})
