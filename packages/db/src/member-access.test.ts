import { describe, expect, it } from 'vitest'
import { cleanAreas, opensArea, seesEverything, visibleProjectIds } from './member-access'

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

  it('opens every product with allProducts', () => {
    const projects = [{ id: 'a' }, { id: 'b' }]
    expect(
      visibleProjectIds({ projectIds: [], groupIds: [], allProducts: true }, projects, []),
    ).toEqual(['a', 'b'])
  })

  it('opens areas: Result with Money and Costs, Incidents always', () => {
    expect(opensArea(null, 'money')).toBe(true)
    expect(opensArea(['errors'], 'errors')).toBe(true)
    expect(opensArea(['errors'], 'money')).toBe(false)
    expect(opensArea(['money'], 'result')).toBe(false)
    expect(opensArea(['money', 'costs'], 'result')).toBe(true)
    expect(opensArea(['errors'], 'incidents')).toBe(true)
    expect(cleanAreas(['logs', 'uptime', 'x'])).toEqual(['uptime', 'logs'])
    expect(cleanAreas(null)).toBeNull()
  })
})
