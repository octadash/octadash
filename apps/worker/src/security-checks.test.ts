import type { TlsReport } from '@octadash/uptime/tls'
import { describe, expect, it } from 'vitest'
import {
  createRdap,
  emailFindings,
  expiryFinding,
  HSTS_MIN_SECONDS,
  headerFindings,
  registeredDomain,
  TLS_CHECKS,
  tlsAsset,
  tlsFindings,
} from './security-checks'

const SAFE = new Headers({
  'strict-transport-security': `max-age=${HSTS_MIN_SECONDS}; includeSubDomains`,
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
})

const checks = (run: { found: { check: string }[] }) => run.found.map((f) => f.check).sort()

describe('headerFindings', () => {
  it('finds nothing on a page with every header', () => {
    const run = headerFindings(
      'site',
      'https://shop.example.com/',
      SAFE,
      'https://shop.example.com',
      'm1',
    )
    expect(run.found).toEqual([])
    expect(run.ran.map((r) => r.check)).toContain('hsts')
  })

  it('finds each missing header of a page', () => {
    const run = headerFindings('site', 'https://shop.example.com/', new Headers(), 'a', null)
    expect(checks(run)).toEqual(['csp', 'frame', 'hsts', 'nosniff', 'referrer'])
  })

  it('takes X-Frame-Options for frame-ancestors, and a short HSTS as missing', () => {
    const headers = new Headers({
      'strict-transport-security': 'max-age=300',
      'x-frame-options': 'DENY',
    })
    const run = headerFindings('site', 'https://a.example.com/', headers, 'a', null)
    expect(checks(run)).toContain('hsts')
    expect(checks(run)).not.toContain('frame')
  })

  it('judges an API only on HSTS and cookies', () => {
    const run = headerFindings('health', 'https://api.example.com/health', new Headers(), 'a', null)
    expect(checks(run)).toEqual(['hsts'])
  })

  it('does not judge HSTS or Secure cookies over plain http', () => {
    const headers = new Headers()
    headers.append('set-cookie', 'sid=1; HttpOnly; SameSite=Lax')
    const run = headerFindings('health', 'http://api.example.com/health', headers, 'a', null)
    expect(run.ran.map((r) => r.check)).not.toContain('hsts')
    expect(run.ran.map((r) => r.check)).not.toContain('cookie_secure')
    expect(run.found).toEqual([])
  })

  it('names the cookies without each flag', () => {
    const headers = new Headers(SAFE)
    headers.append('set-cookie', 'sid=1; Path=/; HttpOnly; Secure; SameSite=Lax')
    headers.append('set-cookie', 'theme=dark; Path=/')
    const run = headerFindings('site', 'https://shop.example.com/', headers, 'a', null)
    expect(checks(run)).toEqual(['cookie_httponly', 'cookie_samesite', 'cookie_secure'])
    expect(run.found.find((f) => f.check === 'cookie_secure')?.detail).toEqual({
      cookies: ['theme'],
    })
  })
})

describe('registeredDomain', () => {
  it('finds the registered domain, also under .com.br', () => {
    expect(registeredDomain('app.shop.example.com.br')).toBe('example.com.br')
    expect(registeredDomain('www.example.com')).toBe('example.com')
  })

  it('leaves out IPs and shared platform domains', () => {
    expect(registeredDomain('203.0.113.5')).toBeNull()
    expect(registeredDomain('my-app.vercel.app')).toBeNull()
    expect(registeredDomain('localhost')).toBeNull()
  })
})

const resolver = (records: Record<string, string[] | 'missing' | 'fail'>) => ({
  async resolveTxt(name: string) {
    const answer = records[name] ?? 'missing'
    if (answer === 'missing') throw Object.assign(new Error('no'), { code: 'ENODATA' })
    if (answer === 'fail') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })
    return answer.map((r) => [r])
  },
})

describe('emailFindings', () => {
  it('finds nothing with SPF and an enforcing DMARC', async () => {
    const run = await emailFindings(
      resolver({
        'example.com': ['v=spf1 include:_spf.google.com ~all', 'google-site-verification=x'],
        '_dmarc.example.com': ['v=DMARC1; p=quarantine; rua=mailto:d@example.com'],
      }),
      'example.com',
      null,
    )
    expect(run.found).toEqual([])
    expect(run.ran).toHaveLength(2)
  })

  it('finds SPF and DMARC missing', async () => {
    const run = await emailFindings(resolver({}), 'example.com', null)
    expect(run.found.map((f) => [f.check, f.detail?.problem])).toEqual([
      ['spf', 'missing'],
      ['dmarc', 'missing'],
    ])
  })

  it('finds an SPF open to every server and a DMARC that only reports', async () => {
    const run = await emailFindings(
      resolver({
        'example.com': ['v=spf1 +all'],
        '_dmarc.example.com': ['v=DMARC1; p=none'],
      }),
      'example.com',
      null,
    )
    expect(run.found.map((f) => [f.check, f.severity, f.detail?.problem])).toEqual([
      ['spf', 'high', 'open'],
      ['dmarc', 'medium', 'none'],
    ])
  })

  it('judges nothing when the lookup fails', async () => {
    const run = await emailFindings(
      resolver({ 'example.com': 'fail', '_dmarc.example.com': 'fail' }),
      'example.com',
      null,
    )
    expect(run).toEqual({ ran: [], found: [] })
  })
})

describe('domain expiry', () => {
  const now = new Date('2026-12-01T12:00:00Z')

  it('is high within 30 days and critical within 7', () => {
    const in20 = expiryFinding('example.com', new Date('2026-12-21T12:00:00Z'), now, null)
    expect(in20.found[0]?.severity).toBe('high')
    const in3 = expiryFinding('example.com', new Date('2026-12-04T12:00:00Z'), now, null)
    expect(in3.found[0]?.severity).toBe('critical')
    const far = expiryFinding('example.com', new Date('2027-06-01T00:00:00Z'), now, null)
    expect(far.found).toEqual([])
    expect(far.ran).toHaveLength(1)
  })

  it('reads the expiration from the registry the IANA list names', async () => {
    const asked: string[] = []
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input)
      asked.push(url)
      if (url.includes('iana.org'))
        return Response.json({ services: [[['br'], ['https://rdap.registro.br/']]] })
      return Response.json({
        events: [
          { eventAction: 'registration', eventDate: '2020-01-01T00:00:00Z' },
          { eventAction: 'expiration', eventDate: '2027-01-01T00:00:00Z' },
        ],
      })
    }) as typeof fetch
    const rdap = createRdap(fakeFetch)
    expect(await rdap.expiry('example.com.br')).toEqual(new Date('2027-01-01T00:00:00Z'))
    expect(await rdap.expiry('example.com')).toBeNull()
    expect(asked).toEqual([
      'https://data.iana.org/rdap/dns.json',
      'https://rdap.registro.br/domain/example.com.br',
    ])
  })
})

describe('resolverAnswersTxt', () => {
  it('tells a resolver that answers no TXT at all', async () => {
    const { resolverAnswersTxt } = await import('./security-checks')
    expect(await resolverAnswersTxt(resolver({}))).toBe(false)
    expect(await resolverAnswersTxt(resolver({ 'google.com': ['v=spf1 -all'] }))).toBe(true)
  })
})

describe('tlsFindings', () => {
  const clean: TlsReport = {
    protocol: 'TLSv1.3',
    cipher: 'TLS_AES_128_GCM_SHA256',
    authorizationError: null,
    bits: 2048,
    curve: null,
    old: { TLSv1: false, 'TLSv1.1': false },
    anonymous: false,
    forwardSecrecy: true,
    revocation: { revoked: false, source: 'crl', revokedAt: null, reason: null },
  }

  it('finds nothing on a modern server, and judged every part', () => {
    const run = tlsFindings(clean, 'shop.example.com', 'm1')
    expect(run.found).toEqual([])
    expect(run.ran.map((r) => r.check).sort()).toEqual([...TLS_CHECKS].sort())
  })

  it('finds old versions, weak ciphers and a short key', () => {
    const run = tlsFindings(
      {
        ...clean,
        bits: 1024,
        old: { TLSv1: true, 'TLSv1.1': true },
        anonymous: false,
        forwardSecrecy: false,
      },
      'old.example.com',
      null,
    )
    expect(checks(run)).toEqual(['tls_cipher', 'tls_key', 'tls_old'])
    expect(run.found.find((f) => f.check === 'tls_old')?.detail).toEqual({
      versions: ['TLSv1', 'TLSv1.1'],
    })
    expect(run.found.find((f) => f.check === 'tls_cipher')?.severity).toBe('medium')
  })

  it('takes a 256-bit elliptic-curve key as strong', () => {
    const run = tlsFindings({ ...clean, bits: 256, curve: 'prime256v1' }, 'a', null)
    expect(checks(run)).not.toContain('tls_key')
  })

  it('tells a self-signed certificate from an incomplete chain', () => {
    expect(
      checks(
        tlsFindings({ ...clean, authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'a', null),
      ),
    ).toEqual(['tls_self_signed'])
    expect(
      checks(
        tlsFindings({ ...clean, authorizationError: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, 'a', null),
      ),
    ).toEqual(['tls_chain'])
  })

  it('a revoked certificate is critical, and unknown revocation is not judged', () => {
    const revoked = tlsFindings(
      {
        ...clean,
        revocation: {
          revoked: true,
          source: 'crl',
          revokedAt: '2026-12-16T10:00:00.000Z',
          reason: 'keyCompromise',
        },
      },
      'a',
      null,
    )
    expect(revoked.found).toMatchObject([
      { check: 'tls_revoked', severity: 'critical', detail: { reason: 'keyCompromise' } },
    ])
    const unknown = tlsFindings({ ...clean, revocation: null }, 'a', null)
    expect(unknown.ran.map((r) => r.check)).not.toContain('tls_revoked')
  })

  it('anonymous ciphers are high', () => {
    const run = tlsFindings({ ...clean, anonymous: true }, 'a', null)
    expect(run.found).toMatchObject([{ check: 'tls_cipher', severity: 'high' }])
  })

  it('does not judge what could not be read', () => {
    const run = tlsFindings(
      {
        ...clean,
        old: { TLSv1: null, 'TLSv1.1': null },
        anonymous: null,
        forwardSecrecy: null,
        bits: null,
        revocation: null,
      },
      'a',
      null,
    )
    expect(run.ran.map((r) => r.check).sort()).toEqual(['tls_chain', 'tls_self_signed'])
  })

  it('names a server by host, and its port when not 443', () => {
    expect(tlsAsset(new URL('https://shop.example.com/health'))).toBe('shop.example.com')
    expect(tlsAsset(new URL('https://shop.example.com:8443/'))).toBe('shop.example.com:8443')
  })
})
