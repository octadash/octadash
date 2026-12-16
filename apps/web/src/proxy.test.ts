import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { contentSecurityPolicy, newNonce } from './lib/csp'
import { proxy } from './proxy'

function request(url: string, host = new URL(url).host) {
  return new NextRequest(url, { headers: { host } })
}

describe('content security policy', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('lets only scripts with the nonce run, eval only in development', () => {
    const policy = contentSecurityPolicy('abc')
    expect(policy).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'")
    expect(policy).not.toContain('unsafe-eval')
    expect(policy).not.toContain('unsafe-inline')
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(contentSecurityPolicy('abc', true)).toContain("'unsafe-eval'")
  })

  it('makes a new nonce of 128 bits every time', () => {
    const a = newNonce()
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(newNonce()).not.toBe(a)
  })

  it('gives each page a fresh nonce, in the request for Next.js and in the response', () => {
    const first = proxy(request('https://panel.example.com/all'))
    const second = proxy(request('https://panel.example.com/all'))
    const policy = first.headers.get('content-security-policy') ?? ''
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1]
    expect(nonce).toBeTruthy()
    expect(second.headers.get('content-security-policy')).not.toBe(policy)
    // NextResponse.next({ request }) passes the new request headers on.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(policy)
  })

  it('still answers a status page domain at its root, with the policy', () => {
    vi.stubEnv('OCTADASH_URL', 'https://panel.example.com')
    const res = proxy(request('https://status.example.org/'))
    expect(res.headers.get('x-middleware-rewrite')).toBe(
      'https://status.example.org/status-domain/status.example.org',
    )
    expect(res.headers.get('content-security-policy')).toContain("'nonce-")
    expect(res.headers.get('x-middleware-request-x-nonce')).toBeTruthy()
  })

  it('never rewrites the panel host, an address or a path other than the root', () => {
    vi.stubEnv('OCTADASH_URL', 'https://panel.example.com')
    for (const url of [
      'https://panel.example.com/',
      'http://10.0.0.5/',
      'https://status.example.org/sign-in',
    ]) {
      expect(proxy(request(url)).headers.get('x-middleware-rewrite')).toBeNull()
    }
  })
})
