import { describe, expect, it } from 'vitest'
import { cleanGroupRules, grantFor, groupsIn, parseGroupRules } from './sso-groups'

const rules = cleanGroupRules([
  {
    group: 'Support',
    role: 'viewer',
    access: { projectIds: ['p1'], groupIds: [], areas: ['errors'] },
  },
  {
    group: 'Billing',
    role: 'member',
    access: { projectIds: [], groupIds: [], allProducts: true, areas: ['money', 'costs'] },
  },
  { group: 'Platform', role: 'admin', access: { projectIds: ['p1'], groupIds: [] } },
  { group: 'support', role: 'admin', access: null },
  { group: 'Bad', role: 'owner', access: null },
])

describe('sso groups', () => {
  it('keeps one rule per group, known roles only, admins without a limit', () => {
    expect(rules.map((r) => r.group)).toEqual(['Support', 'Billing', 'Platform'])
    expect(rules[2]?.access).toBeNull()
  })

  it('reads groups from lists, one name or comma-separated text', () => {
    expect(groupsIn(['a', ' b ', 'a', 3])).toEqual(['a', 'b'])
    expect(groupsIn('a, b')).toEqual(['a', 'b'])
    expect(groupsIn(undefined)).toEqual([])
  })

  it('gives nothing to someone in no listed group', () => {
    expect(grantFor(rules, ['Other'])).toBeNull()
  })

  it('matches names without case', () => {
    expect(grantFor(rules, ['SUPPORT'])).toEqual({
      role: 'viewer',
      access: { projectIds: ['p1'], groupIds: [], allProducts: false, areas: ['errors'] },
    })
  })

  it('adds several groups up: the highest role, every product and area', () => {
    expect(grantFor(rules, ['support', 'billing'])).toEqual({
      role: 'member',
      access: {
        projectIds: [],
        groupIds: [],
        allProducts: true,
        areas: ['errors', 'money', 'costs'],
      },
    })
    expect(grantFor(rules, ['support', 'platform'])).toEqual({ role: 'admin', access: null })
  })

  it('reads stored text and ignores what is broken', () => {
    expect(parseGroupRules(JSON.stringify(rules))).toEqual(rules)
    expect(parseGroupRules('{')).toEqual([])
    expect(parseGroupRules(null)).toEqual([])
  })
})
