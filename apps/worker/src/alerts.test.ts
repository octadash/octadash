import { encryptSecret } from '@octadash/core'
import type { ChannelRow, PendingIncident, PersonTarget } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { alertMessage, chatLine, duration, failureText } from './alert-text'
import {
  actionable,
  broughtErrors,
  channelConfig,
  chatMayRecover,
  isSpike,
  loginsSpiked,
  logsOffNormal,
  planDeliveries,
  quietSignups,
  serviceQuietAfter,
  signupsFell,
  stoppedAfter,
} from './alerts'
import { personTopicOf, planPersonal } from './person-alerts'

const NOW = new Date('2026-11-28T12:10:00Z')
const SECRET = 'a'.repeat(40)

function incident(overrides: Partial<PendingIncident> = {}): PendingIncident {
  return {
    id: 'i1',
    org_id: 'o1',
    kind: 'monitor_down',
    level: 'emergency',
    data: { name: 'Site', url: 'https://example.com', reason: 'HTTP 503' },
    channel_ids: null,
    started_at: new Date('2026-11-28T12:03:00Z'),
    resolved_at: null,
    notified_open_at: null,
    parent_id: null,
    project_id: 'p1',
    project_name: 'Lumen Notes',
    project_slug: 'lumen',
    ...overrides,
  }
}

function channel(overrides: Partial<ChannelRow> = {}): ChannelRow {
  return {
    id: 'c1',
    org_id: 'o1',
    integration: 'telegram',
    name: 'Telegram',
    locale: 'pt-BR',
    config: { chatId: '42' },
    secrets: {},
    enabled: true,
    user_id: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

describe('chat buttons', () => {
  it('only an emergency that opened can be taken or resolved from the message', () => {
    expect(actionable('open', [incident()])).toBe(true)
    expect(actionable('resolve', [incident()])).toBe(false)
    expect(actionable('open', [incident({ kind: 'new_issue' })])).toBe(false)
  })

  it('names the buttons in the channel language', () => {
    const message = alertMessage([incident()], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://octa.example.com',
    })
    expect(message.buttons).toEqual({
      take: 'Estou cuidando',
      resolve: 'Resolvido',
      open: 'Abrir no Octadash',
    })
  })

  it('lists each emergency with a key that stays the same until it resolves', () => {
    const both = [incident(), incident({ id: 'i2' })]
    const options = { now: NOW, locale: 'en' as const, panelUrl: 'https://octa.example.com' }
    const opened = alertMessage(both, 'open', options).items ?? []
    const resolved = alertMessage(both, 'resolve', options).items ?? []
    expect(opened.map((item) => item.key)).toEqual(['i1', 'i2'])
    expect(resolved.map((item) => item.key)).toEqual(['i1', 'i2'])
    expect(opened[0]).toMatchObject({ title: 'Site is down', product: 'Lumen Notes' })
  })
})

describe('chat messages that follow their emergency', () => {
  it('names who is on it, then who closed it, in the channel language', () => {
    expect(chatLine({ takers: [], over: false, closedBy: null }, 'en')).toBeNull()
    expect(chatLine({ takers: ['Ana'], over: false, closedBy: null }, 'en')).toEqual({
      line: '✋ Ana is on it',
      left: ['resolve'],
    })
    expect(
      chatLine({ takers: ['Ana', 'Bia', 'Caio'], over: false, closedBy: null }, 'pt-BR'),
    ).toEqual({
      line: '✋ Ana, Bia e Caio estão cuidando',
      left: ['resolve'],
    })
    expect(chatLine({ takers: ['Ana'], over: true, closedBy: 'Bia' }, 'en')).toEqual({
      line: '✅ Bia marked it resolved',
      left: [],
    })
    expect(chatLine({ takers: [], over: true, closedBy: null }, 'pt-BR')?.line).toBe('✅ Resolvido')
  })
})

describe('cross signals', () => {
  it('judges sign-ups after a deploy against the same hours before', () => {
    const params = { fall: 60, expect: 5, after: 2 }
    expect(signupsFell({ now: 1, before: [6, 6, 6, 6, 6, 6, 6] }, params)).toEqual({
      fell: true,
      expected: 6,
      percent: 83,
    })
    // 3 of 6 is a 50% fall: under the 60% the rule asks.
    expect(signupsFell({ now: 3, before: [6, 6, 6, 6, 6, 6, 6] }, params).fell).toBe(false)
    // 2 becoming 0 is too few to judge.
    expect(signupsFell({ now: 0, before: [2, 2, 2, 2, 2, 2, 2] }, params).fell).toBe(false)
    expect(signupsFell({ now: 0, before: [] }, params).fell).toBe(false)
  })

  it('calls visits without sign-ups only when traffic kept its pace', () => {
    const params = { span: 6, expect: 3, traffic: 70 }
    const row = { signups: 0, views: 300, signupsBefore: 35, viewsBefore: 2_800 }
    expect(quietSignups(row, params)).toEqual({ quiet: true, expected: 5, usualViews: 400 })
    // Traffic fell too: not a broken sign-up.
    expect(quietSignups({ ...row, views: 200 }, params).quiet).toBe(false)
    expect(quietSignups({ ...row, signups: 1 }, params).quiet).toBe(false)
    expect(quietSignups({ ...row, signupsBefore: 14 }, params).quiet).toBe(false)
  })

  it('says a deploy may have broken sign-up, never that it did', () => {
    const message = alertMessage(
      [
        incident({
          kind: 'deploy_signups',
          data: { name: 'web', version: 'v2.4.0', count: 1, expected: 6, hours: 2 },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe('Fewer sign-ups after the deploy of web v2.4.0 on Lumen Notes')
    expect(message.body).toContain('The deploy may have broken sign-up.')
    expect(`${message.title} ${message.body}`).not.toMatch(/caus/i)
    const pt = alertMessage(
      [
        incident({
          kind: 'traffic_no_signups',
          data: { hours: 6, views: 300, usualViews: 400, expected: 5 },
        }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(pt.title).toBe('Visitas sem nenhum cadastro em Lumen Notes nas últimas 6 horas')
    expect(pt.body).toContain('O cadastro pode estar quebrado.')
  })

  it('names the findings a deploy may have exposed', () => {
    const message = alertMessage(
      [
        incident({
          kind: 'deploy_security',
          data: {
            name: 'web',
            commit: 'abcdef1234',
            count: 1,
            findings: [{ check: 'tls_self_signed', asset: 'https://app.example.com' }],
          },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe(
      '1 new security finding after the deploy of web abcdef1 on Lumen Notes',
    )
    expect(message.body).toContain('The deploy may have exposed them.')
  })
})

describe('alert text', () => {
  it('tells e-mail bounces and a missing DKIM key in the channel language', () => {
    const email = alertMessage(
      [
        incident({
          kind: 'email_problems',
          level: 'signal',
          data: {
            emails: 200,
            bounced: 12,
            complained: 0,
            bouncePercent: 6,
            complaintPercent: 0,
            tags: ['welcome'],
          },
        }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(email.title).toContain('E-mails de Lumen Notes voltando: 6% recusados de vez')
    expect(email.body).toContain('A maior parte em: welcome.')
    const dkim = alertMessage(
      [
        incident({
          kind: 'email_dkim',
          level: 'signal',
          data: { name: 'lumen.example', selector: 'resend', status: 'missing' },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(dkim.title).toContain('lumen.example sends e-mail without a DKIM key')
    expect(dkim.body).toContain('resend._domainkey')
    const access = alertMessage(
      [
        incident({
          kind: 'email_onboarding',
          level: 'signal',
          data: { reason: 'missing', signups: 14, emails: 0, delivered: 0, usual: 11.4 },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(access.title).toContain('welcome and password e-mails stopped arriving')
    expect(access.body).toContain('14 people signed up')
    expect(access.body).toContain('may be keeping them')
  })

  it('words the activation and involuntary churn signals as maybes', () => {
    const activation = alertMessage(
      [
        incident({
          kind: 'activation_dropped',
          level: 'signal',
          data: { event: 'project_created', signups: 50, activated: 10, percent: 20, usual: 40 },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(activation.title).toContain('20% of last week')
    expect(activation.body).toContain('10 of 50 people who signed up did project_created')
    expect(activation.body).toContain('may be broken')
    const churn = alertMessage(
      [
        incident({
          kind: 'churn_involuntary',
          level: 'signal',
          data: { currency: 'BRL', lost: 45_000, churned: 5, share: 75, usual: 9_990 },
        }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(churn.title).toContain('R$\u00a0450,00 por mês')
    expect(churn.body).toContain('5 clientes pararam de pagar')
    expect(churn.body).toContain('R$\u00a099,90')
    expect(churn.body).toContain('Pode ser cancelamento involuntário')
  })

  it('says under an emergency that a provider its product uses is down, once for several', () => {
    const providersDown = new Map([
      ['p1', ['OpenAI']],
      ['p2', ['OpenAI', 'Vercel']],
    ])
    const one = alertMessage([incident()], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://octa.example.com',
      providersDown,
    })
    expect(one.body).toBe(
      'Answered HTTP 503. Down for 7 min.\n\nOpenAI, which this product uses, reports an outage now. It may be the cause.',
    )
    const two = alertMessage(
      [incident(), incident({ id: 'i2', project_id: 'p2', project_name: 'Second' })],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com', providersDown },
    )
    expect(two.body.split('\n').at(-1)).toBe(
      'Fornecedores que estes produtos usam informam falha agora: OpenAI, Vercel. Podem ser a causa.',
    )
    // The provider's own signal and a recovery say nothing more.
    const own = alertMessage([incident({ kind: 'provider_down' })], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://octa.example.com',
      providersDown,
    })
    expect(own.body).not.toContain('may be the cause')
    const back = alertMessage([{ ...incident(), resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://octa.example.com',
      providersDown,
    })
    expect(back.body).not.toContain('may be the cause')
    // A provider used by other products says so: one shared incident, not one per product.
    const shared = alertMessage(
      [
        incident({
          kind: 'provider_down',
          data: { name: 'OpenAI', url: 'https://status.openai.com', usedBy: ['Blog', 'Shop'] },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(shared.body).toContain('Blog, Shop also use it, so it may be the same incident there.')
  })

  it('says one outage with its reason and how long', () => {
    const message = alertMessage([incident()], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://octa.example.com/',
    })
    expect(message.title).toBe('Site está fora do ar')
    expect(message.body).toBe('Respondeu HTTP 503. Fora do ar há 7 min.')
    expect(message.project?.name).toBe('Lumen Notes')
    expect(message.url).toBe('https://octa.example.com/p/lumen/uptime')
    expect(message.severity).toBe('critical')
  })

  it('puts the runbook under the opening message, never under the resolved one', () => {
    const data = {
      name: 'Site',
      reason: 'HTTP 503',
      runbook: '1. Restart the app.\n2. Check the deploy.',
    }
    const open = alertMessage([incident({ data })], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://octa.example.com',
    })
    expect(open.body).toBe(
      'Answered HTTP 503. Down for 7 min.\n\nWhat to do:\n1. Restart the app.\n2. Check the deploy.',
    )
    const long = alertMessage(
      [incident({ data: { ...data, runbook: 'x'.repeat(2000) } })],
      'open',
      {
        now: NOW,
        locale: 'pt-BR',
        panelUrl: 'https://octa.example.com',
      },
    )
    expect(long.body).toContain('O roteiro completo está na página da emergência.')
    expect(long.body.length).toBeLessThan(1400)
    const over = alertMessage([incident({ data, resolved_at: NOW })], 'resolve', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://octa.example.com',
    })
    expect(over.body).not.toContain('What to do')
  })

  it('says a monitor is slow with its line, and fast again', () => {
    const data = {
      name: 'API',
      url: 'https://api.example.com/health',
      ms: 2350,
      threshold: 1000,
      checks: 5,
    }
    const open = alertMessage([incident({ kind: 'monitor_slow', level: 'signal', data })], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://octa.example.com',
    })
    expect(open.title).toBe('API está lento')
    expect(open.body).toBe(
      'Respondeu em 2.350 ms, acima do limite de 1.000 ms, 5 checagens seguidas.',
    )
    const back = alertMessage(
      [incident({ kind: 'monitor_slow', level: 'signal', data, resolved_at: NOW })],
      'resolve',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(back.title).toBe('API is fast again')
  })

  it('says what a runaway AI hour cost without rounding a cent away', () => {
    const message = alertMessage(
      [incident({ kind: 'cost_runaway', data: { spent: 12, normal: 0.3, times: 40 } })],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    // A normal hour of 0.3 cents is $0.003, not $0.00.
    expect(message.body).toContain('$0.12 spent in one hour; a normal hour is $0.003.')
  })

  it('says where the month lands against the budget, with cents', () => {
    const data = {
      stage: 'over',
      forecast: 52_349,
      budget: 50_000,
      spent: 31_007,
      warn: 80,
      currency: 'BRL',
    }
    const message = alertMessage(
      [incident({ kind: 'cost_budget', project_name: 'Lumen', data } as never)],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toContain(
      'Lumen deve fechar o mês em R$\u00a0523,49, acima do orçamento de R$\u00a0500,00',
    )
    expect(message.body).toContain('R$\u00a0310,07 gastos até agora')
  })

  it('says how long it was down when it comes back', () => {
    const message = alertMessage(
      [incident({ resolved_at: new Date('2026-11-28T13:33:00Z') })],
      'resolve',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe('Site is back up')
    expect(message.body).toBe('It was down for 1 h 30 min.')
    expect(message.severity).toBe('resolved')
  })

  it('turns several outages into one message listing them', () => {
    const message = alertMessage(
      [
        incident(),
        incident({ id: 'i2', project_name: 'Kitebox', data: { name: 'API', reason: 'timeout' } }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe('2 monitores fora do ar')
    expect(message.project).toBeUndefined()
    expect(message.url).toBe('https://octa.example.com/all/uptime')
    expect(message.body.split('\n')).toEqual([
      '• Lumen Notes: Site está fora do ar. Respondeu HTTP 503. Fora do ar há 7 min.',
      '• Kitebox: API está fora do ar. Não respondeu a tempo. Fora do ar há 7 min.',
    ])
  })

  it('names heartbeats and certificates', () => {
    const missed = alertMessage(
      [
        incident({
          kind: 'heartbeat_missed',
          data: { name: 'Backup', reason: 'no ping for 65 min' },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://x.dev' },
    )
    expect(missed.title).toBe('Backup did not check in')
    expect(missed.body).toBe('No ping for 65 min. Down for 7 min.')
    const cert = alertMessage(
      [
        incident({
          kind: 'cert_expiring',
          data: { name: 'Site', url: 'https://example.com', days: 5 },
        }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://x.dev' },
    )
    expect(cert.title).toBe('O certificado de Site vence em 5 dias')
  })

  it('says an error spike with its normal and the issue behind it', () => {
    const spike = incident({
      kind: 'error_spike',
      data: {
        count: 240,
        normal: 12.4,
        minutes: 15,
        issues: [{ type: 'TypeError', value: 'x is undefined', count: 200 }],
      },
    })
    const open = alertMessage([spike], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev/',
    })
    expect(open.title).toBe('Error spike on Lumen Notes: 240 errors in 15 min')
    expect(open.body).toBe(
      'Normal for this time is about 12. Most: TypeError: x is undefined (200).',
    )
    expect(open.url).toBe('https://x.dev/p/lumen/emergencies/i1')
    const over = alertMessage([{ ...spike, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(over.title).toBe('Os erros de Lumen Notes voltaram ao normal')
    expect(over.body).toBe('O pico durou 7 min.')
  })

  it('lists new security findings and links to the emergency', () => {
    const findings = Array.from({ length: 7 }, (_, i) => ({
      check: i === 0 ? 'tls_old' : 'hsts',
      asset: `s${i}.example.com`,
    }))
    const security = incident({
      kind: 'security_high',
      level: 'signal',
      data: { severity: 'high', count: 7, findings },
    })
    const open = alertMessage([security], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(open.title).toBe('Lumen Notes: 7 new high security problems')
    expect(open.body).toMatch(/^old TLS accepted \(s0\.example\.com\); HSTS missing/)
    expect(open.body).toMatch(/and 2 more$/)
    expect(open.url).toBe('https://x.dev/p/lumen/emergencies/i1')
    const pt = alertMessage(
      [
        {
          ...security,
          kind: 'security_critical',
          data: { severity: 'critical', count: 1, findings: [findings[0]] },
        },
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://x.dev' },
    )
    expect(pt.title).toBe('Lumen Notes: 1 problema novo de segurança crítico')
    const over = alertMessage([{ ...security, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(over.title).toBe(
      'Lumen Notes: os problemas novos de segurança altos foram resolvidos ou aceitos',
    )
  })

  it('says a new issue as a notice, and several as one message', () => {
    const fresh = incident({
      kind: 'new_issue',
      data: { issueId: 'iss1', type: 'TypeError', value: 'x is undefined', culprit: 'app/cart.ts' },
    })
    const one = alertMessage([fresh], 'open', { now: NOW, locale: 'en', panelUrl: 'https://x.dev' })
    expect(one.severity).toBe('info')
    expect(one.title).toBe('New issue on Lumen Notes')
    expect(one.body).toBe('TypeError: x is undefined In app/cart.ts.')
    expect(one.url).toBe('https://x.dev/p/lumen/errors/iss1')
    const many = alertMessage(
      [fresh, { ...fresh, id: 'i2', data: { type: 'RangeError' } }],
      'open',
      {
        now: NOW,
        locale: 'pt-BR',
        panelUrl: 'https://x.dev',
      },
    )
    expect(many.title).toBe('2 issues novas')
    expect(many.body.split('\n')).toEqual([
      '• Issue nova em Lumen Notes. TypeError: x is undefined Em app/cart.ts.',
      '• Issue nova em Lumen Notes. RangeError',
    ])
    expect(many.url).toBe('https://x.dev/all/errors')
  })

  it('says a DNS answer change as a notice with before and after', () => {
    const changed = incident({
      kind: 'dns_changed',
      data: {
        name: 'Pagebird MX',
        url: 'dns://pagebird.com/MX',
        dnsBefore: ['10 mx.pagebird.com'],
        dnsAfter: ['10 mx.elsewhere.example'],
      },
    })
    const one = alertMessage([changed], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(one.severity).toBe('info')
    expect(one.title).toBe('The DNS answer of Pagebird MX changed')
    expect(one.body).toBe('Was: 10 mx.pagebird.com. Now: 10 mx.elsewhere.example.')
    expect(one.url).toBe('https://x.dev/p/lumen/uptime')
    const pt = alertMessage([changed, { ...changed, id: 'i2' }], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(pt.severity).toBe('info')
    expect(pt.body.split('\n')[0]).toBe(
      '• Lumen Notes: A resposta de DNS de Pagebird MX mudou. Antes: 10 mx.pagebird.com. Agora: 10 mx.elsewhere.example.',
    )
  })

  it('needs both the minimum and the multiple of normal for a spike', () => {
    const rule = { times: 5, events: 20 }
    expect(isSpike(19, 0, rule)).toBe(false)
    expect(isSpike(20, 0, rule)).toBe(true)
    expect(isSpike(40, 10, rule)).toBe(false)
    expect(isSpike(50, 10, rule)).toBe(true)
  })

  it('tells logs out of normal by volume or by the share of errors, once there is a normal', () => {
    const rule = { times: 5, lines: 1000, errorShare: 10, errorLines: 50 }
    const base = { count: 0, errors: 0, normal: 200, normalErrorShare: 0.01, days: 7 }
    expect(logsOffNormal({ ...base, count: 999 }, rule)).toBeNull()
    expect(logsOffNormal({ ...base, count: 1000 }, rule)).toBe('volume')
    expect(logsOffNormal({ ...base, count: 1000, normal: 300 }, rule)).toBeNull()
    expect(logsOffNormal({ ...base, count: 2000, days: 2 }, rule)).toBeNull()
    // 60 errors in 500 lines: 12%, over 10% and over 5 × the usual 1%.
    expect(logsOffNormal({ ...base, count: 500, errors: 60 }, rule)).toBe('errors')
    expect(logsOffNormal({ ...base, count: 500, errors: 49 }, rule)).toBeNull()
    expect(
      logsOffNormal({ ...base, count: 500, errors: 60, normalErrorShare: 0.1 }, rule),
    ).toBeNull()
  })

  it('says logs left their normal, with the pattern behind it', () => {
    const logs = incident({
      kind: 'log_volume',
      data: {
        reason: 'errors',
        count: 500,
        normal: 210.4,
        errors: 60,
        share: 12,
        normalShare: 1,
        minutes: 15,
        patterns: [{ id: 'abcdef012345', count: 55, example: 'payment 4411 failed' }],
      },
    })
    const open = alertMessage([logs], 'open', { now: NOW, locale: 'en', panelUrl: 'https://x.dev' })
    expect(open.title).toBe('More error lines than usual on Lumen Notes: 12% of the last 15 min')
    expect(open.body).toBe(
      '60 error lines; about 1% is usual at this time. Most of it: "payment 4411 failed" (55×).',
    )
    const volume = alertMessage([{ ...logs, data: { ...logs.data, reason: 'volume' } }], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(volume.title).toBe('Volume de logs fora do normal em Lumen Notes: 500 linhas em 15 min')
    const back = alertMessage([{ ...logs, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(back.title).toBe('Logs are back to normal on Lumen Notes')
  })

  it('says a key event stopped, since when and its normal', () => {
    const stopped = incident({
      kind: 'key_event_stopped',
      data: {
        event: 'purchase_completed',
        last: '2026-11-28T11:10:00Z',
        normal: 12.3,
        minutes: 30,
      },
    })
    const open = alertMessage([stopped], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(open.title).toBe('purchase_completed stopped on Lumen Notes')
    expect(open.body).toBe('None for 1 h; normal for this time is about 12 an hour.')
    expect(open.url).toBe('https://x.dev/p/lumen/emergencies/i1')
    const back = alertMessage([{ ...stopped, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(back.title).toBe('purchase_completed voltou a chegar em Lumen Notes')
    expect(back.body).toBe('Ficou sem chegar por 1 h.')
  })

  it('says which service went quiet, for how long and its longest quiet at this time', () => {
    const quiet = incident({
      kind: 'service_silent',
      data: { service: 'billing-worker', last: '2026-11-28T11:45:00Z', longest: 5, minutes: 10 },
    })
    const open = alertMessage([quiet], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(open.title).toBe('billing-worker went quiet on Lumen Notes')
    expect(open.body).toBe(
      'No logs, traces or metrics for 25 min; at this time of day, its longest quiet in the last 7 days was 5 min.',
    )
    const pt = alertMessage([quiet], 'open', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(pt.body).toBe(
      'Nenhum log, trace ou métrica há 25 min; neste horário, o maior silêncio dele nos últimos 7 dias foi de 5 min.',
    )
    // Set to fixed minutes: says what it was set to.
    const fixed = incident({
      kind: 'service_silent',
      data: { service: 'billing-worker', last: '2026-11-28T11:45:00Z', fixed: true, minutes: 20 },
    })
    expect(
      alertMessage([fixed], 'open', { now: NOW, locale: 'en', panelUrl: 'https://x.dev' }).body,
    ).toBe('No logs, traces or metrics for 25 min; it is set to tell after 20 min without data.')
    // Opened before the longest quiet was kept: its minutes per hour.
    const older = incident({
      kind: 'service_silent',
      data: { service: 'billing-worker', last: '2026-11-28T11:45:00Z', normal: 57.6, minutes: 10 },
    })
    expect(
      alertMessage([older], 'open', { now: NOW, locale: 'en', panelUrl: 'https://x.dev' }).body,
    ).toBe(
      'No logs, traces or metrics for 25 min; at this time it normally sends in 58 of every 60 minutes.',
    )
    expect(open.url).toBe('https://x.dev/p/lumen/emergencies/i1')
    const back = alertMessage([{ ...quiet, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(back.title).toBe('billing-worker voltou a enviar em Lumen Notes')
    expect(back.body).toBe('Ficou sem enviar por 25 min.')
  })

  it('says a metric alert with its group, value and limit', () => {
    const crossing = incident({
      kind: 'metric_alert',
      data: {
        alert: 'Queue too long',
        metric: 'queue.size',
        group: 'emails',
        comparison: 'above',
        threshold: 1000,
        minutes: 10,
        value: 1520.25,
      },
    })
    const open = alertMessage([crossing], 'open', {
      now: NOW,
      locale: 'en',
      panelUrl: 'https://x.dev',
    })
    expect(open.title).toBe('Metric alert on Lumen Notes: Queue too long (emails)')
    expect(open.body).toBe('queue.size: 1,520.25 over the last 10 min; the limit is above 1,000.')
    const back = alertMessage([{ ...crossing, resolved_at: NOW }], 'resolve', {
      now: NOW,
      locale: 'pt-BR',
      panelUrl: 'https://x.dev',
    })
    expect(back.title).toBe('Queue too long (emails) voltou ao limite em Lumen Notes')
  })

  it('waits for the time a key event normally takes, never less than the minimum', () => {
    const rule = { expected: 5, silence: 30 }
    // 60 an hour every day: 5 take 5 minutes, so the 30-minute minimum applies.
    expect(stoppedAfter({ normal: 60, daysSeen: 7 }, rule)).toBe(30)
    // 2 an hour: 5 take 150 minutes.
    expect(stoppedAfter({ normal: 2, daysSeen: 6 }, rule)).toBe(150)
    // Under 5 a day at this hour: too rare to tell.
    expect(stoppedAfter({ normal: 0.2, daysSeen: 7 }, rule)).toBeNull()
    expect(stoppedAfter({ normal: 0, daysSeen: 0 }, rule)).toBeNull()
  })

  it('never judges a key event that came at this hour on only a few days', () => {
    const rule = { expected: 5, silence: 30 }
    // Two on one evening last week: a normal of 0.3 an hour, but only one day.
    expect(stoppedAfter({ normal: 2 / 7, daysSeen: 1 }, rule)).toBeNull()
    // A busy hour on weekdays only: the weekend quiet is not an outage.
    expect(stoppedAfter({ normal: 20, daysSeen: 5 }, rule)).toBeNull()
  })

  it('judges a service only at times it sends on almost every day', () => {
    const rule = { longest: 2, silence: 10 }
    // A web app that logged when it started and when it failed, on 2 of the
    // 7 days. Its silence is no news, so it never fires.
    expect(serviceQuietAfter({ daysSeen: 2, longestQuiet: 170 }, rule)).toBeNull()
    // A worker exporting metrics every minute, or a cron every 5: the minimum.
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 1 }, rule)).toBe(10)
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 5 }, rule)).toBe(10)
    // A cron that logs once an hour: twice its hour.
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 60 }, rule)).toBe(120)
    // An API that logs only the requests one person makes, every day at this
    // time but with 25-minute gaps between them: a 22-minute gap is normal.
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 25 }, rule)).toBe(50)
    // Quiet for over half the window on a normal day: never judged on its own.
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 95 }, rule)).toBeNull()
    // One day missing (a deploy, a quiet Sunday) still counts as steady.
    expect(serviceQuietAfter({ daysSeen: 6, longestQuiet: 2 }, rule)).toBe(10)
    // Weekdays only: not steady, never judged on its own.
    expect(serviceQuietAfter({ daysSeen: 5, longestQuiet: 2 }, rule)).toBeNull()
    // A bigger multiple waits longer.
    expect(serviceQuietAfter({ daysSeen: 7, longestQuiet: 20 }, { longest: 3, silence: 10 })).toBe(
      60,
    )
  })

  it('follows what was set for one service', () => {
    const rule = { longest: 2, silence: 10 }
    const steady = { daysSeen: 7, longestQuiet: 1 }
    // Off: never, however steady.
    expect(serviceQuietAfter(steady, rule, { mode: 'off', minutes: null })).toBeNull()
    // Fixed: its minutes at any hour, even with no history.
    const fixed = { mode: 'fixed', minutes: 45 } as const
    expect(serviceQuietAfter(steady, rule, fixed)).toBe(45)
    expect(serviceQuietAfter({ daysSeen: 0, longestQuiet: 180 }, rule, fixed)).toBe(45)
  })

  it('formats durations and failures', () => {
    expect(duration(20_000, 'en')).toBe('1 min')
    expect(duration(26 * 3_600_000, 'pt-BR')).toBe('1 d 2 h')
    expect(failureText('ECONNREFUSED', 'pt-BR')).toBe('Conexão recusada')
    expect(failureText('weird', 'en')).toBe('weird')
  })
})

describe('deliveries', () => {
  it('sends to every channel of the organization when the rule names none', () => {
    const deliveries = planDeliveries(
      [incident(), incident({ id: 'i2' }), incident({ id: 'i3', org_id: 'o2' })],
      [
        channel(),
        channel({ id: 'c2', integration: 'webhook' }),
        channel({ id: 'c3', org_id: 'o2' }),
      ],
    )
    expect(deliveries.map((d) => [d.channel.id, d.event, d.incidents.map((i) => i.id)])).toEqual([
      ['c1', 'open', ['i1', 'i2']],
      ['c2', 'open', ['i1', 'i2']],
      ['c3', 'open', ['i3']],
    ])
  })

  it('keeps to the channels a rule names and splits opens from resolves', () => {
    const deliveries = planDeliveries(
      [
        incident({ channel_ids: ['c2'] }),
        incident({ id: 'i2', resolved_at: NOW, channel_ids: ['c2'] }),
      ],
      [channel(), channel({ id: 'c2' })],
    )
    expect(deliveries.map((d) => [d.channel.id, d.event])).toEqual([
      ['c2', 'open'],
      ['c2', 'resolve'],
    ])
  })

  it('never puts a notice in the same message as an emergency', () => {
    const deliveries = planDeliveries(
      [incident(), incident({ id: 'i2', kind: 'new_issue' })],
      [channel()],
    )
    expect(deliveries.map((d) => d.incidents.map((i) => i.id))).toEqual([['i1'], ['i2']])
  })

  it('decrypts the channel secrets into its settings', () => {
    const config = channelConfig(
      channel({ secrets: { botToken: encryptSecret('123:abc', SECRET) } }),
      SECRET,
    )
    expect(config).toEqual({ chatId: '42', botToken: '123:abc' })
  })
})

describe('personal alerts', () => {
  const person = (overrides: Partial<PersonTarget> = {}): PersonTarget => ({
    orgId: 'o1',
    userId: 'u1',
    name: 'Ana',
    email: 'ana@example.com',
    channels: [],
    projectIds: null,
    areas: null,
    ...overrides,
  })

  it('files each incident under its topic', () => {
    expect(personTopicOf(incident())).toBe('emergency')
    expect(personTopicOf(incident({ level: 'signal' }))).toBe('signal')
    expect(personTopicOf(incident({ kind: 'new_issue', level: 'signal' }))).toBe('notice')
  })

  it('sends a person one message per event, only for their products and organization', () => {
    const plan = planPersonal(
      [
        incident({ id: 'a' }),
        incident({ id: 'b', project_id: 'p2' }),
        incident({ id: 'c', resolved_at: NOW }),
        incident({ id: 'd', org_id: 'o2' }),
        incident({ id: 'e', level: 'signal' }),
      ],
      { emergency: [person(), person({ userId: 'u2', projectIds: ['p2'] })] },
    )
    const summary = plan.map((d) => [d.target.userId, d.event, d.incidents.map((i) => i.id)])
    expect(summary).toEqual([
      ['u1', 'open', ['a', 'b']],
      ['u2', 'open', ['b']],
      ['u1', 'resolve', ['c']],
    ])
  })
})

describe('failed logins', () => {
  const params = { times: 5, failures: 20 }

  it('needs the floor and the jump over the hourly normal of the week', () => {
    // A quiet week counts one an hour: 20 typos in an hour is already a spike.
    expect(loginsSpiked(20, 0, params).spiked).toBe(true)
    expect(loginsSpiked(19, 0, params).spiked).toBe(false)
    // 10 an hour is normal (1680 in a week): 40 is only 4 times it.
    expect(loginsSpiked(40, 1680, params).spiked).toBe(false)
    expect(loginsSpiked(50, 1680, params)).toEqual({ spiked: true, expected: 10, times: 5 })
  })

  it('writes the signal with its event and its normal', () => {
    const message = alertMessage(
      [
        incident({
          kind: 'login_failures',
          data: { count: 50, expected: 10, event: 'login_failed' },
        }),
      ],
      'open',
      { now: NOW, locale: 'en', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe('Spike of failed logins on Lumen Notes: 50 in the last hour')
    expect(message.body).toContain('login_failed')
  })
})

describe('deploy and errors', () => {
  it('needs the errors after a deploy to pass both the floor and the jump', () => {
    const params = { before: 3, errors: 10 }
    expect(broughtErrors(0, 12, params)).toBe(true)
    expect(broughtErrors(2, 9, params)).toBe(false)
    expect(broughtErrors(5, 12, params)).toBe(false)
    expect(broughtErrors(5, 15, params)).toBe(true)
  })

  it('says the deploy may have brought the errors, never that it caused them', () => {
    const message = alertMessage(
      [
        incident({
          kind: 'deploy_errors',
          level: 'signal',
          data: {
            name: 'web',
            version: 'v2.3.0',
            minutes: 30,
            before: 1,
            after: 14,
            newIssues: 2,
          },
        }),
      ],
      'open',
      { now: NOW, locale: 'pt-BR', panelUrl: 'https://octa.example.com' },
    )
    expect(message.title).toBe('Mais erros depois do deploy de web v2.3.0 em Lumen Notes')
    expect(message.body).toContain('14 erros nos 30 min depois, 1 nos 30 min antes; 2 erros novos.')
    expect(message.body).toContain('pode ter trazido')
    expect(message.body).not.toMatch(/causou|caused/)
  })
})

describe('chatMayRecover', () => {
  const failed = (status: number) => Object.assign(new Error('no'), { status })

  it('tries again when the chat was slow, down or rate limited', () => {
    expect(chatMayRecover(failed(429))).toBe(true)
    expect(chatMayRecover(failed(502))).toBe(true)
    expect(chatMayRecover(new DOMException('slow', 'TimeoutError'))).toBe(true)
    expect(chatMayRecover(new TypeError('fetch failed'))).toBe(true)
  })

  it('gives up on a message the chat will never edit', () => {
    expect(chatMayRecover(failed(400))).toBe(false)
    expect(chatMayRecover(failed(403))).toBe(false)
    expect(chatMayRecover(new Error('Invalid config'))).toBe(false)
  })
})
