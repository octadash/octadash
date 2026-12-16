import { describe, expect, it } from 'vitest'
import { activationFell } from './activation-signal'

const rule = { under: 30, cohort: 20 }

describe('fewer people activate', () => {
  it('raises when the share that activates falls and sign-ups keep their pace', () => {
    expect(
      activationFell({ signedUp: 50, activated: 10 }, { signedUp: 200, activated: 100 }, rule),
    ).toEqual({ fell: true, rate: 20, usualRate: 50, percent: 60 })
  })

  it('stays quiet when the share holds', () => {
    expect(
      activationFell({ signedUp: 50, activated: 22 }, { signedUp: 200, activated: 100 }, rule).fell,
    ).toBe(false)
  })

  it('leaves out weeks with few sign-ups', () => {
    expect(
      activationFell({ signedUp: 10, activated: 0 }, { signedUp: 40, activated: 20 }, rule).fell,
    ).toBe(false)
  })

  it('leaves out weeks whose sign-ups fell too', () => {
    expect(
      activationFell({ signedUp: 30, activated: 3 }, { signedUp: 200, activated: 100 }, rule).fell,
    ).toBe(false)
  })
})
