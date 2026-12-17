import { describe, expect, it } from 'vitest'
import {
  type Cover,
  inHours,
  nextStep,
  onCallAt,
  type Policy,
  parseEscalationSteps,
  parseHours,
  parseLayers,
  policyFor,
  type Rotation,
  shiftsBetween,
  turnOwner,
  zonedInstant,
} from './oncall'

const weekly: Rotation = {
  timeZone: 'America/Sao_Paulo',
  members: ['ana', 'bruno', 'carla'],
  shiftDays: 7,
  startsOn: '2026-12-07',
  handoffTime: '09:00',
}

describe('zonedInstant', () => {
  it('reads a local time in the zone', () => {
    expect(zonedInstant('2026-12-16', '09:00', 'America/Sao_Paulo').toISOString()).toBe(
      '2026-12-16T12:00:00.000Z',
    )
  })

  it('follows daylight saving', () => {
    expect(zonedInstant('2026-07-01', '09:00', 'Europe/Lisbon').toISOString()).toBe(
      '2026-07-01T08:00:00.000Z',
    )
    expect(zonedInstant('2026-12-01', '09:00', 'Europe/Lisbon').toISOString()).toBe(
      '2026-12-01T09:00:00.000Z',
    )
  })
})

describe('turnOwner', () => {
  it('nobody before the first turn', () => {
    expect(turnOwner(weekly, new Date('2026-12-07T11:59:00Z'))).toBeNull()
  })

  it('hands over at the local time, in order, and wraps', () => {
    expect(turnOwner(weekly, new Date('2026-12-07T12:00:00Z'))).toBe('ana')
    expect(turnOwner(weekly, new Date('2026-12-14T11:59:00Z'))).toBe('ana')
    expect(turnOwner(weekly, new Date('2026-12-14T12:00:00Z'))).toBe('bruno')
    expect(turnOwner(weekly, new Date('2026-12-21T12:00:00Z'))).toBe('carla')
    expect(turnOwner(weekly, new Date('2026-12-28T12:00:00Z'))).toBe('ana')
  })

  it('nobody when the rotation is empty', () => {
    expect(turnOwner({ ...weekly, members: [] }, new Date('2026-12-20T12:00:00Z'))).toBeNull()
  })

  it('daily turns', () => {
    const daily = { ...weekly, shiftDays: 1 }
    expect(turnOwner(daily, new Date('2026-12-08T13:00:00Z'))).toBe('bruno')
    expect(turnOwner(daily, new Date('2026-12-09T11:00:00Z'))).toBe('bruno')
    expect(turnOwner(daily, new Date('2026-12-09T13:00:00Z'))).toBe('carla')
  })
})

describe('onCallAt', () => {
  const at = new Date('2026-12-16T03:00:00Z')

  it('says the turn and when it ends', () => {
    expect(onCallAt(weekly, [], at)).toEqual({
      userId: 'bruno',
      from: new Date('2026-12-14T12:00:00Z'),
      to: new Date('2026-12-21T12:00:00Z'),
      override: false,
    })
  })

  it('an override covers the turn; the newest wins', () => {
    const covers: Cover[] = [
      {
        userId: 'carla',
        startsAt: new Date('2026-12-15T00:00:00Z'),
        endsAt: new Date('2026-12-17T00:00:00Z'),
        createdAt: new Date('2026-12-10T00:00:00Z'),
      },
      {
        userId: 'ana',
        startsAt: new Date('2026-12-16T00:00:00Z'),
        endsAt: new Date('2026-12-16T06:00:00Z'),
        createdAt: new Date('2026-12-11T00:00:00Z'),
      },
    ]
    expect(onCallAt(weekly, covers, at)?.userId).toBe('ana')
    expect(onCallAt(weekly, covers, new Date('2026-12-16T07:00:00Z'))?.userId).toBe('carla')
    expect(onCallAt(weekly, covers, new Date('2026-12-17T00:00:00Z'))?.userId).toBe('bruno')
  })
})

describe('shiftsBetween', () => {
  it('lists turns with overrides cut in', () => {
    const covers: Cover[] = [
      {
        userId: 'carla',
        startsAt: new Date('2026-12-16T00:00:00Z'),
        endsAt: new Date('2026-12-17T00:00:00Z'),
        createdAt: new Date('2026-12-10T00:00:00Z'),
      },
    ]
    const shifts = shiftsBetween(
      weekly,
      covers,
      new Date('2026-12-15T00:00:00Z'),
      new Date('2026-12-22T00:00:00Z'),
    )
    expect(shifts.map((s) => [s.userId, s.from.toISOString(), s.override])).toEqual([
      ['bruno', '2026-12-15T00:00:00.000Z', false],
      ['carla', '2026-12-16T00:00:00.000Z', true],
      ['bruno', '2026-12-17T00:00:00.000Z', false],
      ['carla', '2026-12-21T12:00:00.000Z', false],
    ])
    expect(shifts.at(-1)?.to.toISOString()).toBe('2026-12-22T00:00:00.000Z')
  })

  it('a rotation of one is one long shift', () => {
    const solo = { ...weekly, members: ['ana'] }
    const shifts = shiftsBetween(
      solo,
      [],
      new Date('2026-12-15T00:00:00Z'),
      new Date('2027-01-15T00:00:00Z'),
    )
    expect(shifts).toHaveLength(1)
  })
})

describe('parseEscalationSteps', () => {
  it('keeps known targets and clamps minutes', () => {
    expect(
      parseEscalationSteps([
        {
          targets: [
            { kind: 'oncall', id: 's1' },
            { kind: 'robot', id: 'x' },
          ],
          minutes: 0,
        },
        { targets: [{ kind: 'person', id: 'u1' }], minutes: 99_999 },
        { minutes: 'x' },
      ]),
    ).toEqual([
      { targets: [{ kind: 'oncall', id: 's1' }], minutes: 1 },
      { targets: [{ kind: 'person', id: 'u1' }], minutes: 1440 },
      { targets: [], minutes: 10 },
    ])
    expect(parseEscalationSteps('nope')).toEqual([])
  })
})

describe('policyFor', () => {
  const policy = (id: string, extra: Partial<Policy>): Policy => ({
    id,
    name: id,
    projectIds: [],
    groupIds: [],
    steps: [{ targets: [{ kind: 'oncall', id: 's' }], minutes: 5 }],
    repeat: 0,
    enabled: true,
    createdAt: new Date(),
    ...extra,
  })
  const all = policy('all', {})
  const group = policy('group', { groupIds: ['g1'] })
  const product = policy('product', { projectIds: ['p1'] })

  it('the most specific wins', () => {
    expect(policyFor([all, group, product], 'p1', ['g1'])?.id).toBe('product')
    expect(policyFor([all, group, product], 'p2', ['g1'])?.id).toBe('group')
    expect(policyFor([all, group, product], 'p3', [])?.id).toBe('all')
    expect(policyFor([group, product], 'p3', [])).toBeNull()
  })

  it('skips off policies and policies that tell nobody', () => {
    expect(policyFor([{ ...product, enabled: false }, all], 'p1', [])?.id).toBe('all')
    expect(policyFor([{ ...product, steps: [{ targets: [], minutes: 5 }] }], 'p1', [])).toBeNull()
  })
})

describe('nextStep', () => {
  const at = new Date('2026-12-16T03:00:00Z')
  const steps = [
    { targets: [{ kind: 'oncall' as const, id: 's' }], minutes: 5 },
    { targets: [{ kind: 'person' as const, id: 'u' }], minutes: 10 },
  ]

  it('goes to the next step after the wait', () => {
    expect(nextStep({ steps, repeat: 0 }, 0, 0, at)).toEqual({
      step: 1,
      round: 0,
      at: new Date('2026-12-16T03:05:00Z'),
    })
  })

  it('runs again while rounds are left, then waits once more and ends', () => {
    expect(nextStep({ steps, repeat: 1 }, 1, 0, at)).toEqual({
      step: 0,
      round: 1,
      at: new Date('2026-12-16T03:10:00Z'),
    })
    expect(nextStep({ steps, repeat: 1 }, 1, 1, at)).toEqual({
      step: 2,
      round: 1,
      at: new Date('2026-12-16T03:10:00Z'),
    })
    expect(nextStep({ steps, repeat: 1 }, 2, 1, at)).toBeNull()
  })
})

describe('layers', () => {
  // 2026-12-16 is a Wednesday. Weekdays 09:00 to 18:00 in São Paulo (UTC-3).
  const business: Rotation = {
    timeZone: 'America/Sao_Paulo',
    members: ['ana'],
    shiftDays: 7,
    startsOn: '2026-12-07',
    handoffTime: '09:00',
    hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
  }

  it('covers only its hours', () => {
    expect(inHours(business, new Date('2026-12-16T15:00:00Z'))).toBe(true)
    expect(inHours(business, new Date('2026-12-16T21:00:00Z'))).toBe(false)
    expect(inHours(business, new Date('2026-12-19T15:00:00Z'))).toBe(false)
    expect(onCallAt(business, [], new Date('2026-12-16T22:00:00Z'))).toBeNull()
    const shift = onCallAt(business, [], new Date('2026-12-16T15:00:00Z'))
    expect(shift?.userId).toBe('ana')
    expect(shift?.from.toISOString()).toBe('2026-12-16T12:00:00.000Z')
    expect(shift?.to.toISOString()).toBe('2026-12-16T21:00:00.000Z')
  })

  it('runs past midnight when the window ends before it starts', () => {
    const nights: Rotation = {
      ...business,
      hours: { days: [5], from: '18:00', to: '09:00' },
    }
    // Friday 18 to Saturday 09, São Paulo.
    expect(inHours(nights, new Date('2026-12-18T22:00:00Z'))).toBe(true)
    expect(inHours(nights, new Date('2026-12-19T11:00:00Z'))).toBe(true)
    expect(inHours(nights, new Date('2026-12-19T13:00:00Z'))).toBe(false)
    expect(inHours(nights, new Date('2026-12-17T22:00:00Z'))).toBe(false)
    const whole: Rotation = { ...business, hours: { days: [6, 7], from: '00:00', to: '00:00' } }
    expect(inHours(whole, new Date('2026-12-19T03:00:00Z'))).toBe(true)
    expect(inHours(whole, new Date('2026-12-21T02:59:00Z'))).toBe(true)
    expect(inHours(whole, new Date('2026-12-21T03:00:00Z'))).toBe(false)
  })

  it('puts a business-hours layer over a rotation that covers every hour', () => {
    const schedule: Rotation = {
      ...weekly,
      layers: [{ ...business, name: 'Office', members: ['dani'], hours: business.hours ?? null }],
    }
    expect(onCallAt(schedule, [], new Date('2026-12-16T15:00:00Z'))?.userId).toBe('dani')
    const night = onCallAt(schedule, [], new Date('2026-12-16T23:00:00Z'))
    expect(night?.userId).toBe('bruno')
    expect(night?.from.toISOString()).toBe('2026-12-16T21:00:00.000Z')
    expect(night?.to.toISOString()).toBe('2026-12-17T12:00:00.000Z')
    const shifts = shiftsBetween(
      schedule,
      [],
      new Date('2026-12-16T12:00:00Z'),
      new Date('2026-12-17T12:00:00Z'),
    )
    expect(shifts.map((s) => s.userId)).toEqual(['dani', 'bruno'])
  })

  it('follows the sun: each region in its own office hours, nobody in the gap', () => {
    const sun: Rotation = {
      ...business,
      layers: [
        {
          name: 'Europe',
          timeZone: 'Europe/Lisbon',
          members: ['eva'],
          shiftDays: 7,
          startsOn: '2026-12-07',
          handoffTime: '09:00',
          hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
        },
      ],
    }
    // Lisbon 09:00 = 09:00 UTC in December; São Paulo 09:00 = 12:00 UTC.
    expect(onCallAt(sun, [], new Date('2026-12-16T10:00:00Z'))?.userId).toBe('eva')
    // Both cover 12:00 to 18:00 UTC: the later layer wins.
    expect(onCallAt(sun, [], new Date('2026-12-16T13:00:00Z'))?.userId).toBe('eva')
    expect(onCallAt(sun, [], new Date('2026-12-16T19:00:00Z'))?.userId).toBe('ana')
    expect(onCallAt(sun, [], new Date('2026-12-17T03:00:00Z'))).toBeNull()
    const day = shiftsBetween(
      sun,
      [],
      new Date('2026-12-16T00:00:00Z'),
      new Date('2026-12-17T00:00:00Z'),
    )
    expect(day.map((s) => [s.userId, s.from.toISOString(), s.to.toISOString()])).toEqual([
      ['eva', '2026-12-16T09:00:00.000Z', '2026-12-16T18:00:00.000Z'],
      ['ana', '2026-12-16T18:00:00.000Z', '2026-12-16T21:00:00.000Z'],
    ])
  })

  it('falls to the layer below before a layer starts and where an override covers', () => {
    const schedule: Rotation = {
      ...weekly,
      layers: [
        { ...weekly, name: 'Next year', members: ['zeca'], startsOn: '2027-01-04', hours: null },
      ],
    }
    expect(onCallAt(schedule, [], new Date('2026-12-16T15:00:00Z'))?.userId).toBe('bruno')
    expect(onCallAt(schedule, [], new Date('2027-01-05T15:00:00Z'))?.userId).toBe('zeca')
    const cover: Cover = {
      userId: 'carla',
      startsAt: new Date('2027-01-05T00:00:00Z'),
      endsAt: new Date('2027-01-06T00:00:00Z'),
      createdAt: new Date('2026-12-16T00:00:00Z'),
    }
    expect(onCallAt(schedule, [cover], new Date('2027-01-05T15:00:00Z'))).toMatchObject({
      userId: 'carla',
      override: true,
    })
  })

  it('cleans hours and layers as saved', () => {
    expect(parseHours({ days: [5, 1, 9, 1], from: '09:00', to: '18:00' })).toEqual({
      days: [1, 5],
      from: '09:00',
      to: '18:00',
    })
    expect(parseHours({ days: [], from: '09:00', to: '18:00' })).toBeNull()
    expect(parseHours({ days: [1], from: '9h', to: '18:00' })).toBeNull()
    expect(
      parseLayers([
        { ...weekly, name: 'Ok', hours: null },
        { ...weekly, name: 'Bad zone', timeZone: 'Mars/Base' },
        'nothing',
      ]).map((l) => l.name),
    ).toEqual(['Ok'])
  })
})
