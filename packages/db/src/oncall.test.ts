import { describe, expect, it } from 'vitest'
import {
  type Cover,
  nextStep,
  onCallAt,
  type Policy,
  parseEscalationSteps,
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
