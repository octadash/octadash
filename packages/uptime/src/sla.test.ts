import { describe, expect, it } from 'vitest'
import {
  budgetMs,
  merge,
  monthBounds,
  monthOf,
  productLevel,
  serviceLevel,
  shiftMonth,
  subtract,
} from './sla'

const H = 3_600_000
const DAY = 24 * H

describe('intervals', () => {
  it('merges overlapping and touching stretches', () => {
    expect(
      merge([
        { start: 5, end: 8 },
        { start: 0, end: 2 },
        { start: 2, end: 3 },
        { start: 7, end: 10 },
      ]),
    ).toEqual([
      { start: 0, end: 3 },
      { start: 5, end: 10 },
    ])
  })

  it('cuts holes out of stretches', () => {
    expect(
      subtract(
        [{ start: 0, end: 10 }],
        [
          { start: 2, end: 4 },
          { start: 8, end: 12 },
        ],
      ),
    ).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 8 },
    ])
  })
})

describe('serviceLevel', () => {
  const month = { from: 0, to: 30 * DAY, now: 31 * DAY, since: -DAY }

  it('counts downtime over time, not over checks', () => {
    const level = serviceLevel({
      ...month,
      outages: [{ start: DAY, end: DAY + H }],
      excluded: [],
    })
    expect(level.downMs).toBe(H)
    expect(level.outages).toBe(1)
    expect(level.availability).toBeCloseTo(100 - 100 / 720, 6)
  })

  it('leaves maintenance out of both the downtime and the time that counts', () => {
    const level = serviceLevel({
      ...month,
      outages: [{ start: DAY, end: DAY + 2 * H }],
      excluded: [{ start: DAY + H, end: DAY + 3 * H }],
    })
    expect(level.downMs).toBe(H)
    expect(level.countedMs).toBe(30 * DAY - 2 * H)
  })

  it('ends an open outage now and starts counting when the monitor was created', () => {
    const level = serviceLevel({
      from: 0,
      to: 30 * DAY,
      now: 10 * DAY,
      since: 5 * DAY,
      outages: [{ start: 9 * DAY, end: null }],
      excluded: [],
    })
    expect(level.countedMs).toBe(5 * DAY)
    expect(level.downMs).toBe(DAY)
    expect(level.availability).toBe(80)
  })

  it('says nothing for a period before the monitor existed', () => {
    expect(
      serviceLevel({ from: 0, to: DAY, now: 5 * DAY, since: 2 * DAY, outages: [], excluded: [] })
        .availability,
    ).toBeNull()
  })
})

describe('productLevel', () => {
  it('counts the product down while any monitor is down, once', () => {
    const level = productLevel({
      from: 0,
      to: 10 * H,
      now: 20 * H,
      excluded: [],
      monitors: [
        { since: 0, outages: [{ start: H, end: 3 * H }], excluded: [] },
        { since: 0, outages: [{ start: 2 * H, end: 4 * H }], excluded: [] },
        {
          since: 0,
          outages: [{ start: 6 * H, end: 7 * H }],
          excluded: [{ start: 6 * H, end: 7 * H }],
        },
      ],
    })
    expect(level.downMs).toBe(3 * H)
    expect(level.outages).toBe(1)
    expect(level.availability).toBe(70)
  })
})

it('turns a target into the downtime it allows', () => {
  expect(budgetMs(99.9, 30 * DAY)).toBe(43 * 60_000 + 12_000)
})

describe('months', () => {
  it('steps across years', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
  })

  it('starts a month at local midnight', () => {
    const { from, to } = monthBounds('2026-12', 'America/Sao_Paulo')
    expect(from.toISOString()).toBe('2026-12-01T03:00:00.000Z')
    expect(to.toISOString()).toBe('2027-01-01T03:00:00.000Z')
    expect(monthOf(new Date('2027-01-01T02:00:00Z'), 'America/Sao_Paulo')).toBe('2026-12')
  })
})
