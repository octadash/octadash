import { describe, expect, it } from 'vitest'
import { seesEverything, visibleProjectIds } from './member-access'

describe('member access', () => {
  it('lets owners and admins see every product, never members or viewers', () => {
    expect(seesEverything('owner')).toBe(true)
    expect(seesEverything('admin')).toBe(true)
    expect(seesEverything('member,admin')).toBe(true)
    expect(seesEverything('member')).toBe(false)
    expect(seesEverything('viewer')).toBe(false)
  })

  it('counts a group with the products it has now, among products that exist', () => {
    const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const groups = [
      { id: 'g1', project_ids: ['b', 'gone'] },
      { id: 'g2', project_ids: ['c'] },
    ]
    expect(visibleProjectIds({ projectIds: ['a'], groupIds: ['g1'] }, projects, groups)).toEqual([
      'a',
      'b',
    ])
    expect(visibleProjectIds({ projectIds: ['deleted'], groupIds: [] }, projects, groups)).toEqual(
      [],
    )
  })
})
