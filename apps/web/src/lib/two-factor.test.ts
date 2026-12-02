import { describe, expect, it } from 'vitest'
import { isAppCode, totpSecret } from './two-factor'

describe('isAppCode', () => {
  it('reads six digits as a code from the app', () => {
    expect(isAppCode('123456')).toBe(true)
  })
  it('reads anything else as a backup code', () => {
    expect(isAppCode('abcde-fghij')).toBe(false)
    expect(isAppCode('1234567')).toBe(false)
  })
})

describe('totpSecret', () => {
  it('takes the secret out of the link, in groups of four', () => {
    expect(
      totpSecret(
        'otpauth://totp/Octadash:ana%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Octadash',
      ),
    ).toBe('JBSW Y3DP EHPK 3PXP')
  })
  it('gives nothing for a link without one', () => {
    expect(totpSecret('not a link')).toBeUndefined()
  })
})
