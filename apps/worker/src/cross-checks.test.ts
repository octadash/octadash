import { describe, expect, it } from 'vitest'
import { activationDropped, churnInvoluntary } from './cross-checks'

const params = { weekSignups: 20, activationFall: 30 }

describe('activationDropped', () => {
  it('fires when sign-ups held and fewer activated', () => {
    const check = activationDropped(
      { signedUp: 50, activated: 10 },
      { signedUp: 200, activated: 80 },
      params,
    )
    expect(check).toEqual({ dropped: true, percent: 20, usual: 40 })
  })

  it('stays quiet when activation held', () => {
    expect(
      activationDropped({ signedUp: 50, activated: 19 }, { signedUp: 200, activated: 80 }, params)
        .dropped,
    ).toBe(false)
  })

  it('leaves a fall in sign-ups to the sign-ups signal', () => {
    // 25 sign-ups against 50 a usual week: sign-ups fell, not activation alone.
    expect(
      activationDropped({ signedUp: 25, activated: 2 }, { signedUp: 200, activated: 80 }, params)
        .dropped,
    ).toBe(false)
  })

  it('needs enough sign-ups in both cohorts', () => {
    expect(
      activationDropped({ signedUp: 15, activated: 0 }, { signedUp: 40, activated: 20 }, params)
        .dropped,
    ).toBe(false)
    expect(
      activationDropped({ signedUp: 30, activated: 0 }, { signedUp: 15, activated: 10 }, params)
        .dropped,
    ).toBe(false)
  })

  it('stays open until the share climbs back past three quarters of the fall', () => {
    // Usual 40%; opens at 28% or less, stays open up to 31%.
    const recent = { signedUp: 100, activated: 30 }
    const usual = { signedUp: 400, activated: 160 }
    expect(activationDropped(recent, usual, params).dropped).toBe(false)
    expect(activationDropped(recent, usual, params, true).dropped).toBe(true)
  })
})

describe('churnInvoluntary', () => {
  const rule = { churned: 3, involuntaryShare: 50 }
  const quiet = [
    { churn: 10_000, involuntary: 1_000, churned: 2 },
    { churn: 8_000, involuntary: 0, churned: 1 },
    { churn: 12_000, involuntary: 3_000, churned: 3 },
    { churn: 10_000, involuntary: 0, churned: 2 },
  ]

  it('fires when most of the week lost came after refused charges', () => {
    const check = churnInvoluntary({ churn: 20_000, involuntary: 15_000, churned: 5 }, quiet, rule)
    expect(check).toEqual({ involuntary: true, share: 75, usual: 1_000 })
  })

  it('stays quiet when people canceled themselves', () => {
    expect(
      churnInvoluntary({ churn: 20_000, involuntary: 5_000, churned: 5 }, quiet, rule).involuntary,
    ).toBe(false)
  })

  it('needs enough customers and more than a usual week', () => {
    expect(
      churnInvoluntary({ churn: 5_000, involuntary: 5_000, churned: 2 }, quiet, rule).involuntary,
    ).toBe(false)
    const busy = quiet.map((w) => ({ ...w, involuntary: 12_000 }))
    expect(
      churnInvoluntary({ churn: 20_000, involuntary: 15_000, churned: 5 }, busy, rule).involuntary,
    ).toBe(false)
  })

  it('stays open over three quarters of the share', () => {
    const week = { churn: 20_000, involuntary: 8_000, churned: 1 }
    expect(churnInvoluntary(week, quiet, rule).involuntary).toBe(false)
    expect(churnInvoluntary(week, quiet, rule, true).involuntary).toBe(true)
  })
})
