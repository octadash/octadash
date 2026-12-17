import type { PendingIncident } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { alertMessage } from './alert-text'
import { npsDropped } from './alerts'

/** Answers by score: `promoters` 10s, `passives` 8s, `detractors` 3s. */
const scores = (promoters: number, passives: number, detractors: number) => ({
  10: promoters,
  8: passives,
  3: detractors,
})

describe('npsDropped', () => {
  const params = { points: 10, answers: 20 }

  it('flags a drop of 10 points or more with enough answers on both sides', () => {
    // 50 before (30 promoters, 10 detractors of 40), 20 now (15 and 7 of 40).
    const check = npsDropped({ before: scores(30, 0, 10), recent: scores(15, 18, 7) }, params)
    expect(check).toEqual({ dropped: true, now: 20, before: 50, answers: 40 })
  })

  it('stays quiet on a small drop, or with few answers', () => {
    expect(
      npsDropped({ before: scores(30, 0, 10), recent: scores(28, 2, 10) }, params).dropped,
    ).toBe(false)
    expect(npsDropped({ before: scores(30, 0, 10), recent: scores(1, 0, 9) }, params).dropped).toBe(
      false,
    )
    expect(npsDropped({ before: {}, recent: scores(0, 0, 30) }, params).dropped).toBe(false)
  })
})

describe('nps_dropped text', () => {
  it('says where it is now and where it was', () => {
    const message = alertMessage(
      [
        {
          id: 'i1',
          org_id: 'o1',
          kind: 'nps_dropped',
          level: 'signal',
          data: { value: 20, expected: 50, count: 40 },
          channel_ids: null,
          started_at: new Date('2026-12-16T09:00:00Z'),
          resolved_at: null,
          notified_open_at: null,
          parent_id: null,
          project_id: 'p1',
          project_name: 'Shop',
          project_slug: 'shop',
        } satisfies PendingIncident,
      ],
      'open',
      {
        now: new Date('2026-12-16T09:05:00Z'),
        locale: 'pt-BR',
        panelUrl: 'https://octa.example.com',
      },
    )
    expect(message.title).toBe('O NPS caiu em Shop: 20, eram 50 nos 30 dias antes')
    expect(message.body).toContain('40 respostas nos últimos 30 dias.')
  })
})
