import { describe, expect, it, vi } from 'vitest'

vi.mock('./context', () => ({ services: () => ({}) }))

const { isStrong } = await import('./two-step')

describe('isStrong', () => {
  const none = { twoFactor: false, passkey: false, socialOnly: false }
  it('needs an app code, a passkey or a Google or GitHub only account', () => {
    expect(isStrong(none)).toBe(false)
    expect(isStrong({ ...none, twoFactor: true })).toBe(true)
    expect(isStrong({ ...none, passkey: true })).toBe(true)
    expect(isStrong({ ...none, socialOnly: true })).toBe(true)
  })
})
