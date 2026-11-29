import { describe, expect, it } from 'vitest'
import { buildRows, suggestProduct } from './accounts'

const products = [
  { id: 'p1', name: 'Pagebird' },
  { id: 'p2', name: 'Lumen' },
]

describe('suggestProduct', () => {
  it('offers the one product whose name the row carries, ignoring case and accents', () => {
    expect(suggestProduct('Default project › PAGEBIRD api', products)).toBe('p1')
    expect(suggestProduct('Lúmen', [{ id: 'p2', name: 'Lumen' }])).toBe('p2')
  })

  it('offers nothing when no name or two names match, or the name is too short', () => {
    expect(suggestProduct('Testes', products)).toBeNull()
    expect(suggestProduct('Pagebird and Lumen', products)).toBeNull()
    expect(suggestProduct('ab key', [{ id: 'x', name: 'ab' }])).toBeNull()
  })
})

describe('buildRows', () => {
  const tags = [
    { id: 'proj_a', name: 'Pagebird' },
    { id: 'proj_a/key_1', name: 'Pagebird › Worker', parent: 'proj_a' },
    { id: 'proj_b', name: 'Default project' },
    { id: 'proj_b/key_2', name: 'Default project › Lumen', parent: 'proj_b' },
  ]
  const spend = [
    { tag: 'proj_a', amount: 10, currency: 'USD' },
    { tag: 'proj_a/key_1', amount: 5, currency: 'USD' },
    { tag: 'proj_b/key_2', amount: 2, currency: 'USD' },
    { tag: 'proj_b/key_gone', amount: 1, currency: 'USD' },
    { tag: 'proj_old', amount: 3, currency: 'USD' },
    { tag: '', amount: 4, currency: 'USD' },
  ]

  it('adds a project its keys, keeps dropped keys under their project and lists old ones last', () => {
    const rows = buildRows(tags, spend, [], products)
    expect(rows.map((r) => [r.id, r.parent, r.gone, r.spend[0]?.amount ?? 0])).toEqual([
      ['proj_a', null, false, 15],
      ['proj_a/key_1', 'proj_a', false, 5],
      ['proj_b', null, false, 3],
      ['proj_b/key_2', 'proj_b', false, 2],
      ['proj_b/key_gone', 'proj_b', true, 1],
      ['proj_old', null, true, 3],
    ])
  })

  it('says who claims a row, who takes it through its project, and suggests only free rows', () => {
    const rows = buildRows(tags, spend, [{ projectId: 'p1', tags: ['proj_a'] }], products)
    const row = (id: string) => rows.find((r) => r.id === id)
    expect(row('proj_a')).toMatchObject({ owner: 'p1', inherited: null, suggestion: null })
    expect(row('proj_a/key_1')).toMatchObject({ owner: null, inherited: 'p1', suggestion: null })
    expect(row('proj_b/key_2')).toMatchObject({ owner: null, inherited: null, suggestion: 'p2' })
  })

  it('keeps a claimed row the provider no longer lists, even with no spend', () => {
    const rows = buildRows([], [], [{ projectId: 'p2', tags: ['wrkspc_9'] }], products)
    expect(rows).toEqual([
      {
        id: 'wrkspc_9',
        name: 'wrkspc_9',
        parent: null,
        spend: [],
        owner: 'p2',
        inherited: null,
        gone: true,
        suggestion: null,
      },
    ])
  })

  it('puts a key after its project when the provider list could not be read', () => {
    const rows = buildRows(
      [],
      [
        { tag: 'proj_b/key_1', amount: 5, currency: 'USD' },
        { tag: 'proj_b', amount: 10, currency: 'USD' },
      ],
      [],
      products,
    )
    expect(rows.map((r) => [r.id, r.parent])).toEqual([
      ['proj_b', null],
      ['proj_b/key_1', 'proj_b'],
    ])
  })
})
