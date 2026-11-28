import { browserPrefix } from '@octadash/snippets'
import { describe, expect, it } from 'vitest'
import { scriptTag, trafficSnippet } from './traffic-setup'

const base = {
  ingestUrl: 'https://ingest.example.com/',
  publicKey: 'oct_pk_123',
  persistent: false,
  local: false,
}

describe('traffic setup', () => {
  it('writes the script tag with each option it needs', () => {
    expect(scriptTag(base)).toBe(
      '<script defer src="https://ingest.example.com/y8j704/l.js" data-key="oct_pk_123"></script>',
    )
    expect(scriptTag({ ...base, persistent: true, local: true })).toContain(
      'data-key="oct_pk_123" data-visitor="persistent" data-local>',
    )
  })

  it('places the code where each platform needs it', () => {
    expect(trafficSnippet('nextjs', base).code).toContain(
      '<Script defer src="https://ingest.example.com/y8j704/l.js" data-key="oct_pk_123" />',
    )
    expect(trafficSnippet('wordpress', base).code).toContain("add_action('wp_head'")
    expect(trafficSnippet('html', base).file).toBe('<head>')
  })

  it('gives each key its own neutral path, a letter and five characters', () => {
    const prefixes = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const prefix = browserPrefix(`oct_pk_${i}`)
      expect(prefix).toMatch(/^[a-z][a-z0-9]{5}$/)
      prefixes.add(prefix)
    }
    expect(prefixes.size).toBeGreaterThan(1990)
    expect(browserPrefix('oct_pk_123')).toBe('y8j704')
  })
})
