import { describe, expect, it } from 'vitest'
import { daysText, scheduleInputOf } from './oncall'

const people = new Set(['ana', 'bruno', 'eva'])
const rotation = {
  timeZone: 'America/Sao_Paulo',
  members: ['ana', 'bruno'],
  shiftDays: 7,
  startsOn: '2026-12-14',
  handoffTime: '09:00',
}

describe('scheduleInputOf', () => {
  it('takes a schedule with hours and a layer over it', () => {
    const checked = scheduleInputOf(
      {
        name: 'Primary',
        ...rotation,
        hours: { days: [5, 1, 2, 3, 4], from: '09:00', to: '18:00' },
        layers: [
          {
            name: 'Europe',
            ...rotation,
            timeZone: 'Europe/Lisbon',
            members: ['eva'],
            hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
          },
        ],
      },
      people,
    )
    expect('value' in checked && checked.value).toMatchObject({
      name: 'Primary',
      hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
      layers: [{ name: 'Europe', timeZone: 'Europe/Lisbon', members: ['eva'] }],
    })
  })

  it('keeps an old schedule (no hours, no layers) as it was', () => {
    const checked = scheduleInputOf({ name: 'Primary', ...rotation }, people)
    expect('value' in checked && checked.value).toMatchObject({ hours: null, layers: [] })
  })

  it('names the layer that is wrong', () => {
    expect(
      scheduleInputOf(
        { name: 'Primary', ...rotation, layers: [{ name: 'Nights', ...rotation, members: [] }] },
        people,
      ),
    ).toEqual({ error: 'members', layer: 2 })
    expect(
      scheduleInputOf(
        { name: 'Primary', ...rotation, hours: { days: [], from: '09:00', to: '18:00' } },
        people,
      ),
    ).toEqual({ error: 'hoursDays', layer: 1 })
    expect(
      scheduleInputOf(
        {
          name: 'Primary',
          ...rotation,
          layers: Array.from({ length: 6 }, () => ({ name: 'x', ...rotation })),
        },
        people,
      ),
    ).toEqual({ error: 'tooManyLayers' })
  })
})

describe('daysText', () => {
  const words = { every: 'every day', weekdays: 'weekdays' }
  it('says the days as people do', () => {
    expect(daysText([1, 2, 3, 4, 5, 6, 7], 'en', words)).toBe('every day')
    expect(daysText([5, 4, 3, 2, 1], 'en', words)).toBe('weekdays')
    expect(daysText([6, 7], 'en', words)).toBe('Sat, Sun')
  })
})
