import { describe, expect, it } from 'vitest'
import { isManagerRole } from './members'

describe('isManagerRole', () => {
  it('is true for owners and admins, in a list too, and false for members', () => {
    expect(isManagerRole('owner')).toBe(true)
    expect(isManagerRole('admin')).toBe(true)
    expect(isManagerRole('member, admin')).toBe(true)
    expect(isManagerRole('member')).toBe(false)
    expect(isManagerRole('')).toBe(false)
  })
})
