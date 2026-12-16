import { describe, expect, it } from 'vitest'
import {
  componentState,
  dayState,
  lastDays,
  overallState,
  touchesDay,
  uptimeShare,
} from './status-page'

describe('status page rules', () => {
  it('says what a component is now, maintenance first', () => {
    expect(componentState({ status: 'down', paused: false, inMaintenance: true })).toBe(
      'maintenance',
    )
    expect(componentState({ status: 'down', paused: false, inMaintenance: false })).toBe('down')
    expect(componentState({ status: 'up', paused: true, inMaintenance: false })).toBe('unknown')
  })

  it('paints a day by its share of failed checks', () => {
    expect(dayState(undefined, false)).toBe('none')
    expect(dayState({ day: 'd', checks: 0, downs: 0 }, true)).toBe('maintenance')
    expect(dayState({ day: 'd', checks: 1440, downs: 0 }, true)).toBe('up')
    expect(dayState({ day: 'd', checks: 1440, downs: 3 }, false)).toBe('partial')
    expect(dayState({ day: 'd', checks: 1440, downs: 300 }, false)).toBe('down')
  })

  it('never rounds the uptime up to 100', () => {
    expect(uptimeShare([undefined])).toBeNull()
    expect(uptimeShare([{ day: 'a', checks: 100_000, downs: 1 }])).toBe(99.99)
    expect(uptimeShare([{ day: 'a', checks: 1440, downs: 0 }, undefined])).toBe(100)
    expect(uptimeShare([{ day: 'a', checks: 3, downs: 1 }])).toBe(66.66)
  })

  it('takes the worst of the components and of what people wrote', () => {
    expect(overallState([], [])).toBe('unknown')
    expect(overallState(['up', 'up'], [])).toBe('up')
    expect(overallState(['up', 'maintenance'], [])).toBe('maintenance')
    expect(overallState(['up', 'down'], [])).toBe('partial')
    expect(overallState(['down', 'down'], [])).toBe('major')
    expect(overallState(['up'], ['minor'])).toBe('degraded')
    expect(overallState(['up', 'maintenance'], ['critical'])).toBe('major')
    expect(overallState(['unknown'], [])).toBe('unknown')
  })

  it('counts days in the time zone and finds the ones a window touches', () => {
    const days = lastDays(new Date('2026-12-16T01:00:00Z'), 'America/Sao_Paulo', 3)
    expect(days).toEqual(['2026-12-13', '2026-12-14', '2026-12-15'])
    const window = { from: new Date('2026-12-14T23:00:00Z'), to: new Date('2026-12-15T04:00:00Z') }
    expect(touchesDay('2026-12-14', window, 'America/Sao_Paulo')).toBe(true)
    expect(touchesDay('2026-12-15', window, 'America/Sao_Paulo')).toBe(true)
    expect(touchesDay('2026-12-15', window, 'UTC')).toBe(true)
    expect(touchesDay('2026-12-14', window, 'UTC')).toBe(true)
    expect(touchesDay('2026-12-13', window, 'UTC')).toBe(false)
  })
})
