import type { PendingIncident } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { addDays, localNow, midnight, type SummaryData, summaryDue } from './summary'
import { summaryMessage } from './summary-text'

describe('days in the organization time zone', () => {
  it('reads the local day and minutes', () => {
    expect(localNow(new Date('2026-11-28T11:05:00Z'), 'America/Sao_Paulo')).toEqual({
      day: '2026-11-28',
      minutes: 8 * 60 + 5,
    })
    expect(localNow(new Date('2026-11-28T01:00:00Z'), 'America/Sao_Paulo').day).toBe('2026-11-27')
  })

  it('finds midnight, daylight saving included', () => {
    expect(midnight('2026-11-28', 'America/Sao_Paulo').toISOString()).toBe(
      '2026-11-28T03:00:00.000Z',
    )
    // New York moves its clocks on 2026-03-08: that day has 23 hours.
    const start = midnight('2026-03-08', 'America/New_York')
    const end = midnight('2026-03-09', 'America/New_York')
    expect(start.toISOString()).toBe('2026-03-08T05:00:00.000Z')
    expect(end.getTime() - start.getTime()).toBe(23 * 3_600_000)
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('is due from its hour for three hours', () => {
    expect(summaryDue(7 * 60 + 59, 8)).toBe(false)
    expect(summaryDue(8 * 60, 8)).toBe(true)
    expect(summaryDue(10 * 60 + 59, 8)).toBe(true)
    expect(summaryDue(11 * 60, 8)).toBe(false)
  })
})

const product = {
  id: 'p1',
  name: 'Pagebird',
  slug: 'pagebird',
  uptime: 0.9985,
  emergencies: 1,
  visitors: { now: 1240, before: 1100 },
  signups: { now: 18, before: 0 },
  errors: { now: 42, before: 42, newIssues: 2 },
  paid: { now: 123_400, before: 100_000 },
  ai: { now: 3.2, before: 4 },
}
const quiet = {
  id: 'p2',
  name: 'Acme',
  slug: 'acme',
  uptime: null,
  emergencies: 0,
  visitors: null,
  signups: null,
  errors: null,
  paid: null,
  ai: null,
}
const down = {
  id: 'i1',
  org_id: 'o',
  kind: 'monitor_down',
  level: 'emergency',
  data: { name: 'API' },
  channel_ids: null,
  started_at: new Date('2026-11-28T10:46:00Z'),
  resolved_at: null,
  notified_open_at: null,
  parent_id: null,
  project_id: 'p1',
  project_name: 'Pagebird',
  project_slug: 'pagebird',
} as unknown as PendingIncident
const data: SummaryData = {
  day: '2026-11-27',
  currency: 'BRL',
  products: [product, quiet],
  open: [down],
  complete: true,
}
const now = new Date('2026-11-28T11:00:00Z')

describe('summaryMessage', () => {
  it('lists what is open, then each product against the day before', () => {
    const message = summaryMessage(data, { now, locale: 'en', panelUrl: 'https://o.example/' })
    expect(message.type).toBe('summary')
    expect(message.severity).toBe('warning')
    expect(message.title).toBe('Summary of Friday, November 27')
    expect(message.url).toBe('https://o.example/all')
    expect(message.body).toContain('Open now:\n• Pagebird: API is down. Down for 14 min.')
    expect(message.body).toContain('Pagebird\nUptime 99.85% · 1 emergency')
    expect(message.body).toContain('Visitors 1,240 (+13%) · Sign-ups 18 (day before 0)')
    expect(message.body).toContain('Errors 42 (same) · 2 new issues')
    expect(message.body).toContain('Paid R$1,234.00 (+23%) · AI $3.20 (-20%)')
    expect(message.body).toContain('Nothing received from Acme.')
  })

  it('speaks Portuguese', () => {
    const message = summaryMessage(
      { ...data, open: [], complete: false },
      { now, locale: 'pt-BR', panelUrl: 'https://o.example' },
    )
    expect(message.severity).toBe('info')
    expect(message.title).toBe('Resumo de sexta-feira, 27 de novembro')
    expect(message.body).toContain('Disponibilidade 99,85% · 1 emergência')
    expect(message.body).toContain('Pago R$ 1.234,00 (+23%)')
    expect(message.body).toContain('Nada recebido de Acme.')
    expect(message.body).toContain('Faltam alguns números')
  })

  it('never rounds money: cents stay and less than a cent keeps its digits', () => {
    const small = {
      ...product,
      paid: { now: 790, before: 0 },
      ai: { now: 0.0042, before: 0.0035 },
    }
    const message = summaryMessage(
      { ...data, products: [small], open: [] },
      { now, locale: 'pt-BR', panelUrl: 'https://o.example' },
    )
    expect(message.body).toMatch(/Pago R\$\s7,90 \(dia anterior R\$\s0,00\)/)
    expect(message.body).toMatch(/IA US\$\s0,0042 \(\+20%\)/)
  })

  it('says when nothing came at all', () => {
    const message = summaryMessage(
      { ...data, products: [quiet], open: [] },
      { now, locale: 'en', panelUrl: 'https://o.example' },
    )
    expect(message.body).toBe('A quiet day: nothing received from any product.')
  })

  it('closes a month with its service levels against the targets', () => {
    const message = summaryMessage(
      {
        ...data,
        products: [quiet],
        open: [],
        month: {
          month: '2026-11',
          products: [
            { name: 'Pagebird', availability: 99.9567, target: 99.9, met: true },
            { name: 'Lumen', availability: 99.2, target: 99.5, met: false },
            { name: 'Kitebox', availability: 100, target: null, met: null },
          ],
        },
      },
      { now, locale: 'en', panelUrl: 'https://o.example' },
    )
    expect(message.body).toContain('Service levels of November 2026:')
    expect(message.body).toContain('• Pagebird 99.956% (target 99.9%, met)')
    expect(message.body).toContain('• Lumen 99.2% (target 99.5%, missed)')
    expect(message.body).toContain('• Kitebox 100%')
  })
})
