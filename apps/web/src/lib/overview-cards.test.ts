import { describe, expect, it } from 'vitest'
import { cleanCards, OVERVIEW_CARDS, shownCards } from './overview-cards'

describe('overview cards', () => {
  it('keeps known cards once, in the order given', () => {
    expect(cleanCards(['mrr', 'uptime', 'mrr', 'nope', 3])).toEqual(['mrr', 'uptime'])
  })

  it('reads nothing usable as no choice', () => {
    expect(cleanCards([])).toBeNull()
    expect(cleanCards(['nope'])).toBeNull()
    expect(cleanCards('uptime')).toBeNull()
  })

  it('shows every card in the default order without a choice', () => {
    expect(shownCards(null)).toEqual([...OVERVIEW_CARDS])
    expect(shownCards(['result', 'visitors'])).toEqual(['result', 'visitors'])
  })
})
