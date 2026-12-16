import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkDkim, emailInTrouble, isMailDomain } from './email-checks'

const params = { bounce: 4, complaints: 1, emails: 25 }

describe('emailInTrouble', () => {
  it('needs enough e-mails and a rate at the mark', () => {
    expect(emailInTrouble({ base: 20, hardBounced: 10, complained: 0 }, params, false)).toBe(false)
    expect(emailInTrouble({ base: 100, hardBounced: 4, complained: 0 }, params, false)).toBe(true)
    expect(emailInTrouble({ base: 100, hardBounced: 3, complained: 0 }, params, false)).toBe(false)
    expect(emailInTrouble({ base: 1000, hardBounced: 0, complained: 1 }, params, false)).toBe(true)
  })

  it('stays open until both fall to three quarters of the mark', () => {
    expect(emailInTrouble({ base: 100, hardBounced: 3, complained: 0 }, params, true)).toBe(true)
    expect(emailInTrouble({ base: 100, hardBounced: 2, complained: 0 }, params, true)).toBe(false)
  })
})

describe('checkDkim', () => {
  const key = (bits: number) =>
    generateKeyPairSync('rsa', { modulusLength: bits })
      .publicKey.export({ type: 'spki', format: 'der' })
      .toString('base64')
  const resolver = (records: Record<string, string[]>, fail?: string) => ({
    async resolveTxt(name: string) {
      if (fail) throw Object.assign(new Error(fail), { code: fail })
      const found = records[name]
      if (!found) throw Object.assign(new Error('nodata'), { code: 'ENODATA' })
      // Long records come split in chunks.
      return found.map((r) => [r.slice(0, 200), r.slice(200)])
    },
  })

  it('finds a key, a short one, a revoked one and none', async () => {
    const good = `v=DKIM1; k=rsa; p=${key(2048)}`
    const short = `v=DKIM1; p=${key(512)}`
    const r = resolver({
      'resend._domainkey.shop.example': [good],
      'old._domainkey.shop.example': [short],
      'gone._domainkey.shop.example': ['v=DKIM1; p='],
    })
    expect(await checkDkim(r, 'shop.example', 'resend')).toMatchObject({
      status: 'ok',
      detail: expect.stringContaining('2048 bits'),
    })
    expect(await checkDkim(r, 'shop.example', 'old')).toMatchObject({ status: 'weak' })
    expect(await checkDkim(r, 'shop.example', 'gone')).toMatchObject({ status: 'missing' })
    expect(await checkDkim(r, 'shop.example', 'none')).toMatchObject({ status: 'missing' })
  })

  it('says nothing when the lookup itself failed', async () => {
    expect(await checkDkim(resolver({}, 'ETIMEOUT'), 'shop.example', 'resend')).toBeNull()
  })

  it('checks only domains', () => {
    expect(isMailDomain('shop.example')).toBe(true)
    expect(isMailDomain('23/outbound')).toBe(false)
  })
})
