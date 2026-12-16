import type { StatusDelivery } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { statusMail, statusPageUrl } from './status-mail'

const base: StatusDelivery = {
  notificationId: 'n1',
  subscriberId: 's1',
  email: 'ana@example.com',
  token: 'tok',
  page: {
    id: 'p1',
    orgId: 'o1',
    title: 'Acme status',
    slug: 'acme',
    domain: null,
    locale: 'en',
    emailChannelId: 'c1',
  },
  incident: null,
  maintenance: null,
}

describe('status page e-mails', () => {
  it('writes an incident update with the systems and the way out', () => {
    const mail = statusMail(
      {
        ...base,
        incident: {
          title: 'Payments are failing',
          impact: 'major',
          state: 'identified',
          body: 'The card provider is down.',
          at: new Date('2026-12-16T05:00:00Z'),
          systems: ['Payments', 'API'],
        },
      },
      'https://panel.example.com/',
    )
    expect(mail.subject).toBe('[Acme status] Payments are failing: Identified')
    expect(mail.text).toContain('Affects: Payments, API')
    expect(mail.text).toContain('Status page: https://panel.example.com/status/acme')
    expect(mail.text).toContain('Unsubscribe: https://panel.example.com/status-subscription/tok')
    expect(mail.headers['List-Unsubscribe']).toBe(
      '<https://panel.example.com/api/status-unsubscribe/tok>',
    )
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
  })

  it('writes maintenance in the page language and the organization time zone', () => {
    const mail = statusMail(
      {
        ...base,
        page: { ...base.page, locale: 'pt-BR', domain: 'status.example.com' },
        maintenance: {
          title: 'Banco de dados',
          body: null,
          startsAt: new Date('2026-12-20T05:00:00Z'),
          endsAt: new Date('2026-12-20T06:00:00Z'),
          repeat: 'weekly',
          timeZone: 'America/Sao_Paulo',
        },
      },
      'https://panel.example.com',
    )
    expect(mail.subject).toBe('[Acme status] Manutenção programada: Banco de dados')
    expect(mail.text).toContain('02:00')
    expect(mail.text).toContain('Repete toda semana.')
    expect(mail.text).toContain('Página de status: https://status.example.com')
  })

  it('points to the own domain when there is one', () => {
    expect(statusPageUrl({ slug: 'a', domain: 'status.example.com' }, 'https://x')).toBe(
      'https://status.example.com',
    )
  })
})
