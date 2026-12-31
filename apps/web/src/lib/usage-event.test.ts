import { describe, expect, it } from 'vitest'
import { parseUsageEventState, usageEventHref } from './usage-event'

describe('usage event address', () => {
  it('reads the event, the split and the filters, in order', () => {
    const state = parseUsageEventState({
      name: ' call_ended ',
      by: 'reason',
      fk: ['outcome', 'duration', ' '],
      fo: ['is', 'gt', 'is'],
      fv: ['failed', '30', 'x'],
      period: '24h',
    })
    expect(state.name).toBe('call_ended')
    expect(state.by).toBe('reason')
    expect(state.filters).toEqual([
      { property: 'outcome', op: 'is', value: 'failed' },
      { property: 'duration', op: 'gt', value: '30' },
    ])
    expect(state.period).toEqual({ id: '24h', chosen: true })
  })

  it('takes one filter as plain values and an unknown op as is', () => {
    const state = parseUsageEventState({ name: 'x', fk: 'tool', fo: 'drop table', fv: 'calendar' })
    expect(state.filters).toEqual([{ property: 'tool', op: 'is', value: 'calendar' }])
    expect(state.by).toBeNull()
  })

  it('writes the address back, defaults left out', () => {
    const state = parseUsageEventState({ name: 'call ended', by: 'outcome' })
    const href = usageEventHref('/p/lumen/usage/event', state, {
      by: null,
      filters: [{ property: 'outcome', op: 'missing', value: '' }],
    })
    expect(href).toBe('/p/lumen/usage/event?name=call+ended&fk=outcome&fo=missing&fv=')
    expect(
      parseUsageEventState(Object.fromEntries(new URL(href, 'http://x').searchParams)),
    ).toMatchObject({
      name: 'call ended',
      by: null,
    })
  })
})
