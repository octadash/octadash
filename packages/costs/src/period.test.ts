import { describe, expect, it } from 'vitest'
import { choiceEntries, parseChoice, percentChange, resolveChoice, sameChoice } from './period'

const NOW = new Date('2026-11-28T15:30:00Z')
const SP = 'America/Sao_Paulo'

describe('parseChoice', () => {
  it('reads a preset the page offers, or falls back to its default', () => {
    expect(parseChoice({ period: '7d' }, '24h')).toEqual({ id: '7d', chosen: true })
    expect(parseChoice({ period: '1y' }, '24h')).toEqual({ id: '24h' })
    expect(parseChoice({}, '30d')).toEqual({ id: '30d' })
    expect(parseChoice({ period: 'month' }, '24h')).toEqual({ id: '24h' })
    expect(parseChoice({ period: '24h' }, 'month', 'costs')).toEqual({ id: 'month' })
  })

  it('reads a range of real days, in either order', () => {
    expect(parseChoice({ from: '2026-11-01', to: '2026-11-15', period: '7d' }, '24h')).toEqual({
      id: 'custom',
      from: '2026-11-01',
      to: '2026-11-15',
    })
    expect(parseChoice({ from: '2026-11-15', to: '2026-11-01' }, '24h')).toEqual({
      id: 'custom',
      from: '2026-11-01',
      to: '2026-11-15',
    })
    expect(parseChoice({ from: '2026-02-30', to: '2026-03-01' }, '24h')).toEqual({ id: '24h' })
    expect(parseChoice({ from: '2026-11-01' }, '24h')).toEqual({ id: '24h' })
  })

  it('keeps a preset a person picked, even when it is the default of the page', () => {
    const picked = parseChoice({ period: '30d' }, '30d')
    expect(choiceEntries(picked, '30d')).toEqual([['period', '30d']])
    expect(choiceEntries(parseChoice({}, '30d'), '30d')).toEqual([])
    expect(sameChoice(picked, { id: '30d' })).toBe(true)
  })

  it('writes only what differs from the default', () => {
    expect(choiceEntries({ id: '24h' }, '24h')).toEqual([])
    expect(choiceEntries({ id: '7d' }, '24h')).toEqual([['period', '7d']])
    expect(choiceEntries({ id: 'custom', from: '2026-11-01', to: '2026-11-02' }, '24h')).toEqual([
      ['from', '2026-11-01'],
      ['to', '2026-11-02'],
    ])
    expect(sameChoice({ id: '7d' }, { id: '7d' })).toBe(true)
    expect(
      sameChoice({ id: 'custom', from: 'a', to: 'b' }, { id: 'custom', from: 'a', to: 'c' }),
    ).toBe(false)
  })
})

describe('resolveChoice', () => {
  it('ends now and compares with the same length right before', () => {
    const week = resolveChoice({ id: '7d' }, NOW, 'UTC')
    expect(week.from.toISOString()).toBe('2026-11-21T15:30:00.000Z')
    expect(week.previous).toEqual({ from: new Date('2026-11-14T15:30:00Z'), to: week.from })
    expect([week.chart, week.row, week.span]).toEqual(['hour', 'day', '7d'])
    const day = resolveChoice({ id: '24h' }, NOW, 'UTC')
    expect([day.chart, day.row, day.span]).toEqual(['hour', 'hour', '24h'])
    expect(resolveChoice({ id: '30d' }, NOW, 'UTC').chart).toBe('day')
  })

  it('starts today at local midnight and compares with yesterday until this hour', () => {
    const today = resolveChoice({ id: 'today' }, NOW, SP)
    expect(today.from.toISOString()).toBe('2026-11-28T03:00:00.000Z')
    expect(today.previous.from.toISOString()).toBe('2026-11-27T03:00:00.000Z')
    expect(today.previous.to.toISOString()).toBe('2026-11-27T15:30:00.000Z')
    expect(today.days).toEqual({ from: '2026-11-28', to: '2026-11-28', count: 1 })
  })

  it('takes this month from the 1st and compares with the same days of last month', () => {
    const month = resolveChoice({ id: 'month' }, NOW, SP)
    expect(month.from.toISOString()).toBe('2026-11-01T03:00:00.000Z')
    expect(month.previous.from.toISOString()).toBe('2026-10-01T03:00:00.000Z')
    expect(month.previousDays).toEqual({ from: '2026-10-01', to: '2026-10-28' })
  })

  it('covers whole local days of a range and the as many days before it', () => {
    const range = resolveChoice({ id: 'custom', from: '2026-11-01', to: '2026-11-15' }, NOW, SP)
    expect(range.from.toISOString()).toBe('2026-11-01T03:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-11-16T03:00:00.000Z')
    expect(range.days).toEqual({ from: '2026-11-01', to: '2026-11-15', count: 15 })
    expect(range.previousDays).toEqual({ from: '2026-10-17', to: '2026-10-31' })
    expect(range.chart).toBe('day')
  })

  it('stops a range at now and at the longest data is kept', () => {
    const open = resolveChoice({ id: 'custom', from: '2026-11-27', to: '2026-12-31' }, NOW, SP)
    expect(open.to).toEqual(NOW)
    expect(open.days.to).toBe('2026-11-28')
    const old = resolveChoice({ id: 'custom', from: '2020-01-01', to: '2026-11-28' }, NOW, 'UTC')
    expect(old.days.count).toBe(760)
  })
})

describe('percentChange', () => {
  it('says nothing about change when the previous period had none', () => {
    expect(percentChange(111, 100)).toBe(11)
    expect(percentChange(65, 100)).toBe(-35)
    expect(percentChange(5, 0)).toBeNull()
  })
})
