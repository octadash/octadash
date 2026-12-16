import { describe, expect, it } from 'vitest'
import {
  type CnameResolver,
  crtShHosts,
  hostsFromCertificates,
  orphanVerdict,
  type PageReader,
  subdomainFindings,
} from './subdomains'

const err = (code: string) => Object.assign(new Error(code), { code })

/** A DNS where `cnames` maps names to their CNAME and `missing` names do not exist. */
function fakeDns(cnames: Record<string, string>, missing: string[] = []): CnameResolver {
  return {
    async resolveCname(name) {
      if (cnames[name]) return [cnames[name]]
      throw err(missing.includes(name) ? 'ENOTFOUND' : 'ENODATA')
    },
    async resolve4(name) {
      if (missing.includes(name)) throw err('ENOTFOUND')
      return ['203.0.113.7']
    },
  }
}

const page =
  (body: string, headers: Record<string, string> = {}): PageReader =>
  async () => ({ status: 404, headers: new Headers(headers), body })

describe('hostsFromCertificates', () => {
  it('keeps each name under the domain once, newest certificates first, without wildcards', () => {
    const hosts = hostsFromCertificates('example.com', [
      { name_value: 'old.example.com', not_after: '2020-01-01T00:00:00' },
      {
        name_value: '*.example.com\nexample.com\nshop.example.com',
        not_after: '2027-01-01T00:00:00',
      },
      {
        name_value: 'SHOP.example.com\nother.org\nme@example.com',
        not_after: '2026-01-01T00:00:00',
      },
      { name_value: 'notexample.com' },
    ])
    expect(hosts).toEqual(['shop.example.com', 'old.example.com'])
  })

  it('gives null when crt.sh does not answer, so the domain is read again', async () => {
    const down = (async () => new Response('busy', { status: 502 })) as unknown as typeof fetch
    expect(await crtShHosts('example.com', { fetch: down, retryAfterMs: 1 })).toBeNull()
    let asked = ''
    const ok = (async (url: string) => {
      asked = url
      return Response.json([{ name_value: 'app.example.com' }])
    }) as unknown as typeof fetch
    expect(await crtShHosts('example.com', { fetch: ok })).toEqual(['app.example.com'])
    expect(asked).toBe('https://crt.sh/?q=%25.example.com&output=json')
  })
})

describe('orphanVerdict', () => {
  it('finds a GitHub Pages name nobody claims', async () => {
    const verdict = await orphanVerdict(
      'docs.example.com',
      fakeDns({ 'docs.example.com': 'someone.github.io' }),
      page("<h1>There isn't a GitHub Pages site here.</h1>"),
    )
    expect(verdict.orphan).toEqual({
      provider: 'GitHub Pages',
      target: 'someone.github.io',
      severity: 'high',
    })
  })

  it('finds a bucket that no longer exists as critical', async () => {
    const verdict = await orphanVerdict(
      'files.example.com',
      fakeDns({ 'files.example.com': 'files.example.com.s3.amazonaws.com' }),
      page('<Error><Code>NoSuchBucket</Code></Error>'),
    )
    expect(verdict.orphan?.severity).toBe('critical')
  })

  it('finds a Vercel name by its error header', async () => {
    const verdict = await orphanVerdict(
      'app.example.com',
      fakeDns({ 'app.example.com': 'cname.vercel-dns.com' }),
      page('', { 'x-vercel-error': 'DEPLOYMENT_NOT_FOUND' }),
    )
    expect(verdict.orphan?.provider).toBe('Vercel')
  })

  it('finds an Azure name that no longer resolves', async () => {
    const verdict = await orphanVerdict(
      'old.example.com',
      fakeDns({ 'old.example.com': 'gone-app.azurewebsites.net' }, ['gone-app.azurewebsites.net']),
      page(''),
    )
    expect(verdict.orphan).toMatchObject({ provider: 'Microsoft Azure', severity: 'critical' })
  })

  it('finds a CNAME into a domain nobody holds, and not into one that exists', async () => {
    const lapsed = await orphanVerdict(
      'blog.example.com',
      fakeDns({ 'blog.example.com': 'blog.lapsed-host.com' }, [
        'blog.lapsed-host.com',
        'lapsed-host.com',
      ]),
      page(''),
    )
    expect(lapsed.orphan).toEqual({
      provider: null,
      target: 'lapsed-host.com',
      severity: 'critical',
    })
    const held = await orphanVerdict(
      'blog.example.com',
      fakeDns({ 'blog.example.com': 'blog.held-host.com' }, ['blog.held-host.com']),
      page(''),
    )
    expect(held.orphan).toBeNull()
  })

  it('leaves alone a name with no CNAME, or a provider that still serves it', async () => {
    expect(await orphanVerdict('www.example.com', fakeDns({}), page(''))).toEqual({
      ran: true,
      orphan: null,
    })
    const live = await orphanVerdict(
      'docs.example.com',
      fakeDns({ 'docs.example.com': 'someone.github.io' }),
      page('<h1>Our docs</h1>'),
    )
    expect(live.orphan).toBeNull()
  })

  it('judges nothing when DNS fails or the page does not answer', async () => {
    const broken: CnameResolver = {
      resolveCname: async () => {
        throw err('ETIMEOUT')
      },
      resolve4: async () => [],
    }
    expect((await orphanVerdict('a.example.com', broken, page(''))).ran).toBe(false)
    const silent = await orphanVerdict(
      'docs.example.com',
      fakeDns({ 'docs.example.com': 'someone.github.io' }),
      async () => null,
    )
    expect(silent.ran).toBe(false)
  })
})

describe('subdomainFindings', () => {
  it('reports an orphan and a new name nobody assigned', () => {
    const run = subdomainFindings('docs.example.com', {
      verdict: {
        ran: true,
        orphan: { provider: 'Heroku', target: 'x.herokuapp.com', severity: 'high' },
      },
      unassignedNew: true,
    })
    expect(run.found.map((f) => [f.check, f.severity])).toEqual([
      ['orphan_subdomain', 'high'],
      ['subdomain_new', 'medium'],
    ])
  })

  it('judges nothing it could not check', () => {
    const run = subdomainFindings('a.example.com', {
      verdict: { ran: false, orphan: null },
      unassignedNew: false,
    })
    expect(run.ran).toEqual([{ check: 'subdomain_new', asset: 'a.example.com' }])
    expect(run.found).toEqual([])
  })
})
