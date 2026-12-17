import { describe, expect, it } from 'vitest'
import { readTakeLink, signTakeLink, TAKE_LINK_MAX, takeLinkUrl } from './take-link'

const secret = 'a-test-secret-of-enough-length-000000'
const now = new Date('2026-12-16T12:00:00Z')
const claim = {
  org: 'org-1',
  user: 'user-1',
  incidents: ['inc-1', 'inc-2'],
  until: now.getTime() + 60_000,
}

describe('take links', () => {
  it('reads back what was signed', () => {
    expect(readTakeLink(secret, signTakeLink(secret, claim), now)).toEqual(claim)
  })

  it('refuses a changed, foreign or old link', () => {
    const token = signTakeLink(secret, claim)
    const [payload, signature] = token.split('.')
    const other = Buffer.from(
      JSON.stringify({ o: 'org-2', u: 'user-1', i: ['inc-1'], x: claim.until }),
    ).toString('base64url')
    expect(readTakeLink(secret, `${other}.${signature}`, now)).toBeNull()
    expect(readTakeLink('another-secret-of-enough-length-0000', token, now)).toBeNull()
    expect(readTakeLink(secret, token, new Date(claim.until + 1))).toBeNull()
    expect(readTakeLink(secret, `${payload}`, now)).toBeNull()
    expect(readTakeLink(secret, 'nonsense', now)).toBeNull()
  })

  it('names at most the first emergencies and makes a panel address', () => {
    const many = { ...claim, incidents: Array.from({ length: 30 }, (_, i) => `inc-${i}`) }
    const read = readTakeLink(secret, signTakeLink(secret, many), now)
    expect(read?.incidents).toHaveLength(TAKE_LINK_MAX)
    expect(takeLinkUrl('https://octa.example.com/', secret, claim)).toMatch(
      /^https:\/\/octa\.example\.com\/take\?t=[\w-]+\.[\w-]+$/,
    )
  })
})
