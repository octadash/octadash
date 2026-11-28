import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isAllowedRedirect, pkceMatches, redirectMatches } from './oauth'

describe('where an app may send the person back', () => {
  it('takes https, this computer over http and an app scheme', () => {
    expect(isAllowedRedirect('https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(isAllowedRedirect('http://127.0.0.1:33418/callback')).toBe(true)
    expect(isAllowedRedirect('http://localhost:6274/oauth/callback')).toBe(true)
    expect(isAllowedRedirect('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(true)
  })

  it('refuses plain http elsewhere, script schemes and fragments', () => {
    expect(isAllowedRedirect('http://example.com/callback')).toBe(false)
    expect(isAllowedRedirect('javascript:alert(1)')).toBe(false)
    expect(isAllowedRedirect('data:text/html,hi')).toBe(false)
    expect(isAllowedRedirect('file:///etc/passwd')).toBe(false)
    expect(isAllowedRedirect('https://claude.ai/callback#x')).toBe(false)
    expect(isAllowedRedirect('not a url')).toBe(false)
  })

  it('matches exactly, except the port of this computer', () => {
    const registered = ['https://claude.ai/cb', 'http://127.0.0.1/callback']
    expect(redirectMatches(registered, 'https://claude.ai/cb')).toBe(true)
    expect(redirectMatches(registered, 'https://claude.ai/cb2')).toBe(false)
    expect(redirectMatches(registered, 'http://127.0.0.1:51234/callback')).toBe(true)
    expect(redirectMatches(registered, 'http://127.0.0.1:51234/other')).toBe(false)
    expect(redirectMatches(registered, 'http://localhost:51234/callback')).toBe(false)
  })
})

describe('PKCE', () => {
  it('checks the verifier against the S256 challenge', () => {
    const verifier = 'a'.repeat(43)
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    expect(pkceMatches(verifier, challenge)).toBe(true)
    expect(pkceMatches('b'.repeat(43), challenge)).toBe(false)
    expect(pkceMatches('short', challenge)).toBe(false)
  })
})
