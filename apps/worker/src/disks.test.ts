import type { PendingIncident } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { alertMessage } from './alert-text'
import { diskFilling } from './alerts'

const RULE = { hours: 48, full: 90 }

describe('disk filling', () => {
  it('tells when the line reaches full within the hours set', () => {
    // 70% used, +1 point an hour: full in 30 hours.
    const trend = { current: 0.7, perHour: 0.01, points: 72 }
    const told = diskFilling(trend, RULE, false)
    expect(told.filling).toBe(true)
    expect(told.hoursLeft).toBeCloseTo(30)
  })

  it('stays quiet on a disk that fills slowly or not at all', () => {
    expect(diskFilling({ current: 0.5, perHour: 0.001, points: 72 }, RULE, false).filling).toBe(
      false,
    )
    expect(diskFilling({ current: 0.5, perHour: -0.01, points: 72 }, RULE, false)).toEqual({
      filling: false,
      hoursLeft: null,
    })
  })

  it('needs some hours of history before drawing a line', () => {
    expect(diskFilling({ current: 0.5, perHour: 0.1, points: 3 }, RULE, false)).toEqual({
      filling: false,
      hoursLeft: null,
    })
  })

  it('tells a disk already past the limit even when it is not growing', () => {
    expect(diskFilling({ current: 0.93, perHour: 0, points: 72 }, RULE, false).filling).toBe(true)
  })

  it('keeps an open one open until there is some room, so it does not flap', () => {
    // 89% used: under 90%, but still within the 2 points of margin.
    expect(diskFilling({ current: 0.89, perHour: 0, points: 72 }, RULE, true).filling).toBe(true)
    expect(diskFilling({ current: 0.89, perHour: 0, points: 72 }, RULE, false).filling).toBe(false)
    // 60 hours left: over 48, under 48 × 1.5.
    const slow = { current: 0.4, perHour: 0.01, points: 72 }
    expect(diskFilling(slow, RULE, true).filling).toBe(true)
    expect(diskFilling(slow, RULE, false).filling).toBe(false)
  })

  it('says how full it is and when it fills', () => {
    const incident: PendingIncident = {
      id: 'i1',
      org_id: 'o1',
      kind: 'disk_filling',
      level: 'emergency',
      data: { name: 'vps-1 /', percent: 82.5, hoursLeft: 20, perDay: 9.6 },
      channel_ids: null,
      started_at: new Date('2026-12-16T10:00:00Z'),
      resolved_at: null,
      notified_open_at: null,
      parent_id: null,
      project_id: 'p1',
      project_name: 'Lumen Notes',
      project_slug: 'lumen',
    }
    const options = { now: new Date('2026-12-16T10:05:00Z'), panelUrl: 'https://octa.example.com' }
    const en = alertMessage([incident], 'open', { ...options, locale: 'en' })
    expect(en.title).toBe('Disk vps-1 / is filling up on Lumen Notes')
    expect(en.body).toBe('82.5% used, full in about 20 h at this pace (+9.6 points a day).')
    expect(en.url).toBe('https://octa.example.com/p/lumen/emergencies/i1')
    const pt = alertMessage([incident], 'open', { ...options, locale: 'pt-BR' })
    expect(pt.body).toBe('82,5% usado, cheio em cerca de 20 h neste ritmo (+9,6 pontos por dia).')
  })
})
