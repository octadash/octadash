import type { ChannelRow, Policy, Schedule } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { pageMessage } from './alert-text'
import { reachPerson, recipientsOf } from './oncall'

const org = 'org-1'
const at = new Date('2026-12-16T03:00:00Z')

const schedule: Schedule = {
  id: 'sched',
  name: 'Primary',
  timeZone: 'UTC',
  members: ['ana', 'bruno'],
  savedMembers: ['ana', 'bruno'],
  shiftDays: 7,
  startsOn: '2026-12-14',
  handoffTime: '09:00',
  hours: null,
  layers: [],
}

const channel = {
  id: 'chan',
  org_id: org,
  name: 'Ops Telegram',
  integration: 'telegram',
  locale: 'en',
  enabled: true,
} as unknown as ChannelRow

const people = new Map([
  ['ana', { name: 'Ana', email: 'ana@example.com', orgIds: [org] }],
  ['bruno', { name: 'Bruno', email: 'bruno@example.com', orgIds: [org] }],
  ['gone', { name: 'Gone', email: 'gone@example.com', orgIds: ['org-2'] }],
])

const policy = (targets: Policy['steps'][number]['targets']): Policy => ({
  id: 'pol',
  name: 'Everything',
  projectIds: [],
  groupIds: [],
  steps: [{ targets, minutes: 5 }],
  repeat: 0,
  enabled: true,
  createdAt: at,
})

describe('recipientsOf', () => {
  const context = { at, schedules: [schedule], overrides: [], people, channels: [channel] }

  it('calls whoever is on call, chosen people and channels, each once', () => {
    const found = recipientsOf(
      { org_id: org },
      policy([
        { kind: 'oncall', id: 'sched' },
        { kind: 'person', id: 'ana' },
        { kind: 'channel', id: 'chan' },
        { kind: 'channel', id: 'chan' },
      ]),
      0,
      context,
    )
    expect(found.map((r) => [r.kind, r.name, r.kind === 'person' ? r.schedule : null])).toEqual([
      ['person', 'Ana', 'Primary'],
      ['channel', 'Ops Telegram', null],
    ])
  })

  it('skips people of other organizations, missing schedules and steps', () => {
    expect(
      recipientsOf(
        { org_id: org },
        policy([
          { kind: 'person', id: 'gone' },
          { kind: 'oncall', id: 'deleted' },
          { kind: 'channel', id: 'other-org' },
        ]),
        0,
        context,
      ),
    ).toEqual([])
    expect(
      recipientsOf({ org_id: org }, policy([{ kind: 'person', id: 'ana' }]), 3, context),
    ).toEqual([])
  })
})

describe('reachPerson', () => {
  const message = { severity: 'critical' as const, title: 'API is down', body: '', occurredAt: at }
  const ctx = { fetch, signal: AbortSignal.timeout(1000) }

  it('says so when the organization has no email channel', async () => {
    expect(
      await reachPerson({ id: 'ana', name: 'Ana', email: 'ana@example.com' }, message, null, ctx),
    ).toEqual({ ok: false, via: null, error: 'no-email-channel' })
  })

  it('emails through a Resend channel', async () => {
    const calls: unknown[] = []
    const fake = (async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)))
      return new Response('{"id":"1"}', { status: 200 })
    }) as unknown as typeof fetch
    const result = await reachPerson(
      { id: 'ana', name: 'Ana', email: 'ana@example.com' },
      message,
      {
        integration: 'resend',
        config: { apiKey: 're_x', from: 'Octadash <alerts@example.com>', to: 'team@example.com' },
      },
      { fetch: fake, signal: AbortSignal.timeout(1000) },
    )
    expect(result).toEqual({ ok: true, via: 'email', error: null })
    expect(calls[0]).toMatchObject({ to: ['ana@example.com'] })
  })
})

describe('pageMessage', () => {
  const incident = {
    id: 'i1',
    org_id: org,
    kind: 'manual',
    level: 'emergency' as const,
    data: { name: 'Customers cannot pay by Pix', by: 'Ana' },
    channel_ids: null,
    started_at: at,
    resolved_at: null,
    notified_open_at: at,
    parent_id: null,
    project_id: 'p1',
    project_name: 'Acme Shop',
    project_slug: 'acme-shop',
  }

  it('says why the person is called, and how long nobody took it', () => {
    const first = pageMessage([incident], {
      now: at,
      locale: 'en',
      panelUrl: 'https://octadash.example.com',
      waitedMs: null,
    })
    expect(first.title).toBe('Acme Shop: Customers cannot pay by Pix')
    expect(first.body).toContain('You are being called for this')
    expect(first.body).toContain('Opened by Ana.')
    expect(first.url).toBe('https://octadash.example.com/p/acme-shop/emergencies/i1')
    const later = pageMessage([incident], {
      now: at,
      locale: 'pt-BR',
      panelUrl: 'https://octadash.example.com',
      waitedMs: 10 * 60_000,
    })
    expect(later.body).toContain('Ninguém assumiu em 10 min')
  })
})
