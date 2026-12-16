import type { PendingIncident } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { alertMessage } from './alert-text'
import { organicDropped } from './alerts'

const incident = (kind: string, data: Record<string, unknown>): PendingIncident => ({
  id: 'i1',
  org_id: 'o1',
  kind,
  level: 'signal',
  data,
  channel_ids: null,
  started_at: new Date('2026-12-16T10:00:00Z'),
  resolved_at: null,
  notified_open_at: null,
  parent_id: null,
  project_id: 'p1',
  project_name: 'Lumen Notes',
  project_slug: 'lumen',
})
const options = { now: new Date('2026-12-16T10:05:00Z'), panelUrl: 'https://octa.example.com' }

describe('visits from search', () => {
  it('falls only past the percent, with enough visits to judge', () => {
    const rule = { organic: 40, visits: 50 }
    expect(organicDropped(50, 100, rule)).toBe(true)
    expect(organicDropped(61, 100, rule)).toBe(false)
    expect(organicDropped(0, 40, rule)).toBe(false)
  })

  it('names the SEO findings open, which may be related', () => {
    const open = incident('organic_dropped', {
      count: 40,
      expected: 100,
      percent: 60,
      findings: [{ check: 'noindex', asset: 'https://lumen.example.com/' }],
    })
    const en = alertMessage([open], 'open', { ...options, locale: 'en' })
    expect(en.title).toBe('Visits from search fell on Lumen Notes: 60% under a usual week')
    expect(en.body).toBe(
      '40 in the last 7 days, about 100 in a usual week. Open in SEO, may be related: the page says noindex.',
    )
    const pt = alertMessage([open], 'open', { ...options, locale: 'pt-BR' })
    expect(pt.title).toBe('Visitas da busca caíram em Lumen Notes: 60% abaixo de uma semana normal')
  })

  it('lists what hides a site from search', () => {
    const blocked = incident('seo_blocked', {
      count: 1,
      findings: [{ check: 'robots_blocks_all', asset: 'https://lumen.example.com/' }],
    })
    const en = alertMessage([blocked], 'open', { ...options, locale: 'en' })
    expect(en.title).toBe('Lumen Notes tells search engines to stay out')
    expect(en.body).toBe('robots.txt shuts every page (https://lumen.example.com/)')
  })
})
