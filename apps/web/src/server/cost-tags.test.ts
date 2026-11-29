import { describe, expect, it } from 'vitest'
import { withChosen } from './cost-tags'

describe('withChosen', () => {
  it('keeps a chosen tag the provider no longer lists, so saving does not drop it', () => {
    const list = withChosen([{ id: 'a', name: 'Site key' }], ['a', 'gone'])
    expect(list).toEqual([
      { id: 'a', name: 'Site key' },
      { id: 'gone', name: 'gone' },
    ])
  })

  it('stays null when the provider gave no list, so ids are typed', () => {
    expect(withChosen(null, ['a'])).toBeNull()
  })
})
