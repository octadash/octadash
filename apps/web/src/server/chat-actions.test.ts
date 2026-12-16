import { describe, expect, it } from 'vitest'
import {
  buttonsAddress,
  canActOnEmergencies,
  type LinkClaim,
  readLink,
  signLink,
  telegramSecret,
} from './chat-actions'

const SECRET = 's'.repeat(40)
const NOW = new Date('2026-12-16T04:00:00Z')
const claim: LinkClaim = {
  org: 'o1',
  channel: 'c1',
  integration: 'slack',
  person: 'T1:U1',
  name: 'ana',
  action: 'take',
  ref: 'r1',
  until: NOW.getTime() + 60_000,
}

describe('chat links', () => {
  it('reads back a link it signed, until it expires', () => {
    const token = signLink(SECRET, claim)
    expect(readLink(SECRET, token, NOW)).toEqual(claim)
    expect(readLink(SECRET, token, new Date(NOW.getTime() + 120_000))).toBeNull()
  })

  it('refuses a link signed with another secret or changed on the way', () => {
    const token = signLink(SECRET, claim)
    expect(readLink('x'.repeat(40), token, NOW)).toBeNull()
    const [, signature] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ ...claim, person: 'T1:U2' })).toString('base64url')
    expect(readLink(SECRET, `${forged}.${signature}`, NOW)).toBeNull()
    expect(readLink(SECRET, 'nonsense', NOW)).toBeNull()
  })

  it('gives each channel its own address and Telegram secret', () => {
    expect(buttonsAddress('https://octa.example.com/', 'slack', 'c1')).toBe(
      'https://octa.example.com/api/chat/slack/c1',
    )
    expect(telegramSecret(SECRET, 'c1')).toMatch(/^[0-9a-f]{64}$/)
    expect(telegramSecret(SECRET, 'c1')).not.toBe(telegramSecret(SECRET, 'c2'))
  })

  it('lets every role act except read-only', () => {
    expect(canActOnEmergencies('member')).toBe(true)
    expect(canActOnEmergencies('owner')).toBe(true)
    expect(canActOnEmergencies('viewer')).toBe(false)
    expect(canActOnEmergencies('viewer,member')).toBe(true)
    expect(canActOnEmergencies('')).toBe(false)
  })
})
