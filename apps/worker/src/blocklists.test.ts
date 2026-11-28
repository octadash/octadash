import { browserPrefix } from '@octadash/snippets'
import { describe, expect, it } from 'vitest'
import {
  blockedBy,
  checkBlocklists,
  type Party,
  parseList,
  productsToCheck,
  scriptUrls,
  uncloaked,
} from './blocklists'

const third: Party = { third: true, strictThird: true }
const sameHost: Party = { third: false, strictThird: false }
const sub: Party = { third: false, strictThird: true }

function blocked(rules: string, url: string, party: Party = third) {
  return blockedBy(parseList(rules), url, party)
}

describe('parseList', () => {
  it('skips comments, headers and cosmetic rules', () => {
    const list = parseList(
      '[Adblock Plus 2.0]\n! Title: x\n# hosts comment\nexample.com##.ad\nexample.com#@#.ad\n##.banner\n||tracker.example^',
    )
    expect(list.block.map((r) => r.raw)).toEqual(['||tracker.example^'])
  })

  it('keeps exceptions apart', () => {
    const list = parseList('||cdn.example^\n@@||cdn.example/ok.js')
    expect(list.block).toHaveLength(1)
    expect(list.allow).toHaveLength(1)
  })
})

describe('blockedBy', () => {
  it('matches a host rule on the host and its subdomains, not on a longer name', () => {
    expect(blocked('||ingest.example^', 'https://ingest.example/k3x9qa/l.js')).toBe(
      '||ingest.example^',
    )
    expect(blocked('||example.com^', 'https://in.example.com/v')).toBe('||example.com^')
    expect(blocked('||example.com^', 'https://notexample.com/v')).toBeNull()
  })

  it('matches paths, wildcards, separators, anchors and regexes', () => {
    expect(blocked('/o/v1/script.js', 'https://a.example/o/v1/script.js')).not.toBeNull()
    expect(blocked('/o/*/events', 'https://a.example/o/v1/events')).not.toBeNull()
    expect(blocked('/l.js^', 'https://a.example/k3x9qa/l.js?v=1')).not.toBeNull()
    expect(blocked('/l.js^', 'https://a.example/k3x9qa/l.json')).toBeNull()
    expect(blocked('|https://a.example/', 'https://a.example/x')).not.toBeNull()
    expect(blocked('|https://a.example/', 'https://b.example/https://a.example/')).toBeNull()
    expect(blocked('/v|', 'https://a.example/k3x9qa/v')).not.toBeNull()
    expect(blocked('/v|', 'https://a.example/k3x9qa/view')).toBeNull()
    expect(blocked('/\\/[a-z0-9]{6}\\/l\\.js/', 'https://a.example/k3x9qa/l.js')).not.toBeNull()
    expect(blocked('/collect$script', 'https://a.example/collect')).not.toBeNull()
  })

  it('lets an exception through', () => {
    expect(
      blocked('||ingest.example^\n@@||ingest.example/k3x9qa/', 'https://ingest.example/k3x9qa/v'),
    ).toBeNull()
  })

  it('ignores rules for other kinds of request than the script makes', () => {
    expect(blocked('/k3x9qa/$image', 'https://a.example/k3x9qa/l.js')).toBeNull()
    expect(blocked('*$ping,third-party', 'https://a.example/k3x9qa/v')).toBeNull()
    expect(blocked('/k3x9qa/$script,image', 'https://a.example/k3x9qa/l.js')).not.toBeNull()
    expect(blocked('/k3x9qa/$~image', 'https://a.example/k3x9qa/l.js')).not.toBeNull()
  })

  it('ignores rules that change a response or only apply on other sites', () => {
    expect(blocked('/k3x9qa/$removeparam=utm', 'https://a.example/k3x9qa/v')).toBeNull()
    expect(blocked('/k3x9qa/$csp=script-src', 'https://a.example/k3x9qa/v')).toBeNull()
    expect(blocked('/k3x9qa/$domain=news.example', 'https://a.example/k3x9qa/v')).toBeNull()
    expect(blocked('/k3x9qa/$domain=~news.example', 'https://a.example/k3x9qa/v')).not.toBeNull()
  })

  it('follows whose request it is', () => {
    const url = 'https://e.pagebird.com/k3x9qa/v'
    expect(blocked('/k3x9qa/$third-party', url, third)).not.toBeNull()
    expect(blocked('/k3x9qa/$third-party', url, sub)).toBeNull()
    expect(blocked('/k3x9qa/$3p', url, sameHost)).toBeNull()
    expect(blocked('/k3x9qa/$1p', url, sameHost)).not.toBeNull()
    expect(blocked('/k3x9qa/$strict3p', url, sub)).not.toBeNull()
    expect(blocked('/k3x9qa/$strict3p', url, sameHost)).toBeNull()
  })
})

const key = 'oct_pk_123'
const prefix = browserPrefix(key)

describe('scriptUrls', () => {
  it('checks the neutral and old paths on the ingest, as a third party', () => {
    const urls = scriptUrls({
      ingestUrl: 'https://ingest.example/',
      browserAddress: null,
      prefixes: [prefix],
      sentryId: '7',
    })
    expect(urls.map((u) => u.url)).toEqual([
      `https://ingest.example/${prefix}/l.js`,
      `https://ingest.example/${prefix}/v`,
      `https://ingest.example/${prefix}/x`,
      'https://ingest.example/o/v1/script.js',
      'https://ingest.example/o/v1/events',
      'https://ingest.example/api/7/envelope/',
    ])
    expect(urls.every((u) => u.party.third)).toBe(true)
  })

  it('checks the own address instead: a subdomain, or a path on the same host', () => {
    const subdomain = scriptUrls({
      ingestUrl: 'https://ingest.example',
      browserAddress: 'https://e.pagebird.com',
      prefixes: [prefix],
      sentryId: null,
    })
    expect(subdomain.map((u) => u.url)).toEqual([
      `https://e.pagebird.com/${prefix}/l.js`,
      `https://e.pagebird.com/${prefix}/v`,
      `https://e.pagebird.com/${prefix}/x`,
    ])
    expect(subdomain[0]?.party).toEqual(sub)
    const path = scriptUrls({
      ingestUrl: null,
      browserAddress: 'https://pagebird.com/m/',
      prefixes: [prefix],
      sentryId: null,
    })
    expect(path[0]).toEqual({ url: `https://pagebird.com/m/${prefix}/l.js`, party: sameHost })
  })

  it('reads a subdomain that points at the ingest as the ingest', () => {
    const urls = [{ url: `https://e.pagebird.com/${prefix}/v`, party: sub }]
    expect(uncloaked(urls, 'e.pagebird.com', 'ingest.example')).toEqual([
      { url: `https://ingest.example/${prefix}/v`, party: third },
    ])
  })
})

describe('productsToCheck', () => {
  const row = {
    org_id: 'o',
    project_id: 'p',
    ingest_id: '7',
    browser_address: null,
    public_key: key,
  }
  it('keeps products with a page script or the Sentry browser SDK', () => {
    const products = productsToCheck(
      [
        { ...row, platform: 'html', areas: ['traffic'] },
        { ...row, platform: 'nextjs', areas: ['errors'], public_key: 'oct_pk_456' },
        { ...row, project_id: 'api', platform: 'node', areas: ['errors', 'logs'] },
      ],
      'https://ingest.example',
    )
    expect(products).toEqual([
      {
        orgId: 'o',
        projectId: 'p',
        ingestUrl: 'https://ingest.example',
        browserAddress: null,
        prefixes: [prefix],
        sentryId: '7',
      },
    ])
  })
})

describe('checkBlocklists', () => {
  const product = {
    orgId: 'o',
    projectId: 'p',
    ingestUrl: 'https://ingest.example',
    browserAddress: null,
    prefixes: [prefix],
    sentryId: null,
  }
  const lists = [
    { id: 'a', name: 'List A', url: 'https://lists.example/a.txt' },
    { id: 'b', name: 'List B', url: 'https://lists.example/b.txt' },
  ]

  it('names each list and rule that blocks, and the lists it could not read', async () => {
    const fetcher = (async (url: string) =>
      url.endsWith('a.txt')
        ? new Response('||ingest.example^$third-party\n')
        : new Response('', { status: 503 })) as unknown as typeof fetch
    const result = await checkBlocklists([product], { fetch: fetcher, lists })
    expect(result.failed).toEqual(['List B'])
    expect(result.hits.get('p')?.[0]).toEqual({
      list: 'List A',
      rule: '||ingest.example^$third-party',
      url: `https://ingest.example/${prefix}/l.js`,
    })
  })

  it('finds a subdomain a blocker follows to the ingest', async () => {
    const fetcher = (async () =>
      new Response('||ingest.example^$third-party\n')) as unknown as typeof fetch
    const result = await checkBlocklists(
      [{ ...product, ingestUrl: null, browserAddress: 'https://e.pagebird.com' }],
      {
        fetch: fetcher,
        lists: lists.slice(0, 1),
        resolveCname: async () => ['ingest.example'],
      },
    )
    expect(result.hits.get('p')?.[0]?.url).toBe(`https://ingest.example/${prefix}/l.js`)
  })

  it('reads no list when no product has a page script', async () => {
    const fetcher = (async () => {
      throw new Error('should not fetch')
    }) as unknown as typeof fetch
    expect(await checkBlocklists([], { fetch: fetcher, lists })).toEqual({
      hits: new Map(),
      failed: [],
    })
  })
})
