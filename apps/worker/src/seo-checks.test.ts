import { describe, expect, it } from 'vitest'
import {
  attributes,
  parsePage,
  parseRobots,
  parseSitemap,
  type SiteRead,
  samePage,
  saysNoindex,
  seoFindings,
  structuredDataProblem,
} from './seo-checks'

const base = 'https://shop.example.com/'

describe('parseRobots', () => {
  it('reads the group for everyone and the sitemaps', () => {
    const rules = parseRobots(
      'User-agent: *\nDisallow: /admin\n\nSitemap: /sitemap.xml\nSitemap: https://cdn.example.com/s.xml',
      base,
    )
    expect(rules).toEqual({
      blocksAll: false,
      sitemaps: ['https://shop.example.com/sitemap.xml', 'https://cdn.example.com/s.xml'],
    })
  })

  it('sees a site shut to every robot', () => {
    expect(parseRobots('User-agent: *\nDisallow: /', base).blocksAll).toBe(true)
    expect(parseRobots('User-agent: *\nDisallow: / # all of it', base).blocksAll).toBe(true)
    // Something allowed back is not shut.
    expect(parseRobots('User-agent: *\nDisallow: /\nAllow: /blog', base).blocksAll).toBe(false)
    // An empty Disallow allows everything.
    expect(parseRobots('User-agent: *\nDisallow:', base).blocksAll).toBe(false)
  })

  it('follows the Googlebot group when there is one', () => {
    const text = 'User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /'
    expect(parseRobots(text, base).blocksAll).toBe(false)
    const shut =
      'User-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nAllow: /'
    expect(parseRobots(shut, base).blocksAll).toBe(true)
  })
})

describe('parseSitemap', () => {
  it('reads a URL set, an index and a text sitemap', () => {
    const set = parseSitemap(
      '<?xml version="1.0"?><urlset xmlns="x"><url><loc> https://shop.example.com/a?x=1&amp;y=2 </loc></url><url><loc><![CDATA[https://shop.example.com/b]]></loc></url></urlset>',
    )
    expect(set).toEqual({
      index: false,
      locs: ['https://shop.example.com/a?x=1&y=2', 'https://shop.example.com/b'],
      valid: true,
    })
    const index = parseSitemap(
      '<sitemapindex><sitemap><loc>https://shop.example.com/s1.xml</loc></sitemap></sitemapindex>',
    )
    expect(index.index).toBe(true)
    expect(parseSitemap('https://shop.example.com/\nhttps://shop.example.com/c\n').valid).toBe(true)
  })

  it('says when it is not a sitemap', () => {
    expect(parseSitemap('<!doctype html><html><body>Not found</body></html>').valid).toBe(false)
    expect(parseSitemap('<urlset></urlset>').valid).toBe(false)
  })
})

describe('parsePage', () => {
  const html = `<!doctype html><html lang="pt-BR"><head>
    <title>Shop &amp; more</title>
    <meta name="description" content="Things to buy">
    <meta name='robots' content='index, follow'>
    <meta property="og:title" content="Shop">
    <meta property="og:image" content="/og.png">
    <link rel="canonical" href="https://shop.example.com/">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization"}</script>
    <script>const fake = '<a href="/from-js">x</a><title>Wrong</title>'</script>
    </head><body>
    <!-- <a href="/commented">x</a> -->
    <a href="/pricing">Pricing</a><a href="/pricing#plans">Plans</a>
    <a href="https://other.example.org/">Elsewhere</a><a href="mailto:a@b.c">Mail</a>
    <a href="/private" rel="nofollow">Private</a>
    </body></html>`

  it('reads what search engines and previews read', () => {
    const meta = parsePage(html, base)
    expect(meta).toEqual({
      lang: 'pt-BR',
      title: 'Shop & more',
      description: 'Things to buy',
      robots: 'index, follow',
      canonical: 'https://shop.example.com/',
      openGraph: { title: 'Shop', image: 'https://shop.example.com/og.png' },
      jsonLd: ['{"@context":"https://schema.org","@type":"Organization"}'],
      links: ['https://shop.example.com/pricing'],
    })
  })

  it('takes attributes in any quoting', () => {
    const found = attributes('<meta NAME=robots content="noindex" data-x>')
    expect(found.get('name')).toBe('robots')
    expect(found.get('content')).toBe('noindex')
    expect(found.has('data-x')).toBe(true)
  })
})

describe('small judgements', () => {
  it('reads noindex from the tag or the header', () => {
    expect(saysNoindex('noindex, follow', null)).toBe(true)
    expect(saysNoindex('none', null)).toBe(true)
    expect(saysNoindex('', 'googlebot: noindex')).toBe(true)
    expect(saysNoindex('index, follow', 'noarchive')).toBe(false)
  })

  it('compares canonical pages without fragment or trailing slash', () => {
    expect(samePage('https://Shop.example.com/a/', 'https://shop.example.com/a#x')).toBe(true)
    expect(samePage('https://shop.example.com/a', 'https://www.shop.example.com/a')).toBe(false)
  })

  it('checks JSON-LD is JSON with a type', () => {
    expect(structuredDataProblem(['{"@type":"Product"}'])).toBeNull()
    expect(structuredDataProblem(['{"@graph":[{"@type":"A"},{"@type":"B"}]}'])).toBeNull()
    expect(structuredDataProblem(['{"@type":"A",}'])).toBe('json')
    expect(structuredDataProblem(['{"name":"no type"}'])).toBe('type')
  })
})

const goodPage = parsePage(
  `<html lang="en"><head><title>A good shop for good things</title>
  <meta name="description" content="d"><meta property="og:title" content="t">
  <meta property="og:image" content="/og.png"><link rel="canonical" href="/">
  <script type="application/ld+json">{"@type":"WebSite"}</script></head></html>`,
  base,
)

const site = (over: Partial<SiteRead> = {}): SiteRead => ({
  asset: base,
  monitorId: 'm1',
  page: { url: base, status: 200, noindexHeader: null, meta: goodPage },
  robots: { status: 200, rules: { blocksAll: false, sitemaps: [] } },
  sitemap: { url: `${base}sitemap.xml`, read: { index: false, locs: [base], valid: true } },
  sitemapLooked: true,
  sitemapPages: [{ url: base, status: 200, redirected: false, noindex: false }],
  links: [{ url: `${base}pricing`, status: 200 }],
  openGraphImage: { url: `${base}og.png`, status: 200 },
  ...over,
})

describe('seoFindings', () => {
  it('finds nothing on a healthy site, and judges every check', () => {
    const run = seoFindings(site())
    expect(run.found).toEqual([])
    expect(run.ran.map((r) => r.check)).toContain('broken_links')
    expect(run.ran.map((r) => r.check)).toContain('noindex')
  })

  it('calls a site meant to be found and hidden from search critical', () => {
    const shut = seoFindings(
      site({
        robots: { status: 200, rules: { blocksAll: true, sitemaps: [] } },
        page: {
          url: base,
          status: 200,
          noindexHeader: 'noindex',
          meta: goodPage,
        },
      }),
    )
    expect(shut.found.map((f) => [f.check, f.severity])).toEqual([
      ['robots_blocks_all', 'critical'],
      ['noindex', 'critical'],
    ])
  })

  it('leaves an app behind a login with one low finding', () => {
    const app = seoFindings(
      site({
        sitemap: null,
        sitemapPages: [],
        page: {
          url: base,
          status: 200,
          noindexHeader: null,
          meta: { ...goodPage, robots: 'noindex' },
        },
      }),
    )
    expect(app.found.map((f) => [f.check, f.severity])).toEqual([['not_for_search', 'low']])
    // Every other check counts as judged, so old findings resolve.
    expect(app.ran.map((r) => r.check)).toContain('title_missing')
  })

  it('lists broken, moved and hidden pages of the sitemap', () => {
    const run = seoFindings(
      site({
        sitemapPages: [
          { url: `${base}a`, status: 404, redirected: false, noindex: false },
          { url: `${base}b`, status: null, redirected: false, noindex: false },
          { url: `${base}c`, status: 200, redirected: true, noindex: false },
          { url: `${base}d`, status: 200, redirected: false, noindex: true },
        ],
        links: [
          { url: `${base}gone`, status: 410 },
          { url: `${base}slow`, status: null },
        ],
      }),
    )
    const byCheck = new Map(run.found.map((f) => [f.check, f]))
    expect(byCheck.get('sitemap_broken')?.detail).toMatchObject({ count: 2, read: 4 })
    expect(byCheck.get('sitemap_redirects')?.detail).toMatchObject({ pages: [`${base}c`] })
    expect(byCheck.get('sitemap_noindex')?.severity).toBe('high')
    // A link that did not answer is not called broken: only a 4xx or 5xx.
    expect(byCheck.get('broken_links')?.detail).toMatchObject({ count: 1 })
  })

  it('finds a missing sitemap and robots.txt, a bad title and broken markup', () => {
    const meta = {
      ...goodPage,
      title: 'Hi',
      description: null,
      lang: null,
      canonical: 'https://other.example.com/',
      openGraph: { title: null, image: null },
      jsonLd: ['{oops'],
    }
    const run = seoFindings(
      site({
        robots: { status: 404, rules: null },
        sitemap: null,
        sitemapPages: [],
        openGraphImage: null,
        page: { url: base, status: 200, noindexHeader: null, meta },
      }),
    )
    expect(run.found.map((f) => f.check).sort()).toEqual(
      [
        'canonical_elsewhere',
        'description_missing',
        'lang_missing',
        'open_graph_missing',
        'robots_missing',
        'sitemap_missing',
        'structured_data_invalid',
        'title_length',
      ].sort(),
    )
  })

  it('judges nothing when neither the page nor robots.txt answered', () => {
    expect(seoFindings(site({ page: null, robots: null }))).toEqual({ ran: [], found: [] })
  })

  it('calls an error on robots.txt critical: search engines stop reading the site', () => {
    const run = seoFindings(site({ robots: { status: 503, rules: null } }))
    expect(run.found.map((f) => [f.check, f.severity])).toEqual([['robots_error', 'critical']])
  })
})
