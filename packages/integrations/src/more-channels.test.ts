import { describe, expect, it, vi } from 'vitest'
import { googleChat, pagerduty, pushover, teams } from './builtin'
import { googleChatMessage } from './builtin/google-chat'
import { pagerDutyEvents } from './builtin/pagerduty'
import { pushoverForm } from './builtin/pushover'
import { teamsMessage } from './builtin/teams'
import { formFields } from './form'
import type { AlertMessage } from './types'

const message: AlertMessage = {
  severity: 'critical',
  title: 'Site is down',
  body: 'Answered HTTP 503 <gateway>',
  project: { id: 'p1', name: 'Lumen Notes' },
  url: 'https://octa.example.com/p/lumen/uptime',
  occurredAt: new Date('2026-12-16T04:00:00Z'),
  buttons: { take: "I'm on it", resolve: 'Resolved', open: 'Open in Octadash' },
  items: [
    { key: 'inc-1', title: 'Site is down', product: 'Lumen Notes' },
    { key: 'inc-2', title: 'API is down', product: 'Lumen Notes' },
  ],
}

type Calls = { mock: { calls: [string, RequestInit][] } }
function recorder(status = 200, answer: unknown = {}) {
  return vi.fn(async () => Response.json(answer, { status })) as unknown as typeof fetch & Calls
}

describe('Microsoft Teams', () => {
  const cfg = teams.config.parse({
    webhookUrl:
      'https://prod-01.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=x',
  })

  it('posts one Adaptive Card with the title, product, details and a link', async () => {
    const fetchFn = recorder(202)
    await teams.send(message, cfg, { fetch: fetchFn })
    const [url, init] = fetchFn.mock.calls[0] ?? []
    expect(url).toBe(cfg.webhookUrl)
    const body = JSON.parse(init?.body as string)
    expect(body).toEqual(teamsMessage(message))
    const card = body.attachments[0]
    expect(card.contentType).toBe('application/vnd.microsoft.card.adaptive')
    expect(card.content.version).toBe('1.4')
    expect(card.content.body[0]).toMatchObject({ text: '🔴 Site is down', color: 'Attention' })
    expect(card.content.body[1].text).toBe('Lumen Notes')
    expect(card.content.actions).toEqual([
      { type: 'Action.OpenUrl', title: 'Open in Octadash', url: message.url },
    ])
  })

  it('keeps the URL secret, takes only https, and says what failed', async () => {
    expect(teams.secretKeys).toContain('webhookUrl')
    expect(teams.config.safeParse({ webhookUrl: 'http://example.com/x' }).success).toBe(false)
    const result = await teams.test(cfg, {
      fetch: recorder(400, { error: { message: 'The workflow is turned off' } }),
    })
    expect(result).toEqual({ ok: false, message: 'The workflow is turned off' })
  })
})

describe('Google Chat', () => {
  const cfg = googleChat.config.parse({
    webhookUrl: 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t',
  })

  it('accepts only a space webhook', () => {
    expect(
      googleChat.config.safeParse({ webhookUrl: 'https://example.com/v1/spaces/A' }).success,
    ).toBe(false)
  })

  it('sends bold title, product, details and a link, with < and > made harmless', async () => {
    const fetchFn = recorder()
    await googleChat.send(message, cfg, { fetch: fetchFn })
    const body = JSON.parse(fetchFn.mock.calls[0]?.[1].body as string)
    expect(body).toEqual(googleChatMessage(message))
    expect(body.text).toBe(
      '🔴 *Site is down*\n_Lumen Notes_\nAnswered HTTP 503 ‹gateway›\n<https://octa.example.com/p/lumen/uptime|Open in Octadash>',
    )
  })
})

describe('Pushover', () => {
  const keys = { appToken: 'a'.repeat(30), userKey: 'u'.repeat(30) }

  it('rings through quiet hours for emergencies, and repeats only when asked', () => {
    const plain = pushoverForm(message, pushover.config.parse(keys))
    expect(plain.get('priority')).toBe('1')
    expect(plain.get('retry')).toBeNull()
    expect(plain.get('url')).toBe(message.url)
    expect(plain.get('message')).toBe('Lumen Notes\nAnswered HTTP 503 <gateway>')
    const repeating = pushoverForm(message, pushover.config.parse({ ...keys, repeat: true }))
    expect(repeating.get('priority')).toBe('2')
    expect(repeating.get('retry')).toBe('60')
    expect(repeating.get('expire')).toBe('3600')
    expect(
      pushoverForm({ ...message, severity: 'resolved' }, pushover.config.parse(keys)).get(
        'priority',
      ),
    ).toBe('-1')
  })

  it('tags each repeating emergency and stops its retries once it is resolved', async () => {
    const cfg = pushover.config.parse({ ...keys, repeat: true })
    expect(pushoverForm(message, cfg).get('tags')).toBe('octadash-inc-1,octadash-inc-2')
    const fetch = recorder(200, { status: 1 })
    await pushover.send({ ...message, severity: 'resolved' }, cfg, { fetch })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.pushover.net/1/receipts/cancel_by_tag/octadash-inc-1.json',
      'https://api.pushover.net/1/receipts/cancel_by_tag/octadash-inc-2.json',
      'https://api.pushover.net/1/messages.json',
    ])
    const once = recorder(200, { status: 1 })
    await pushover.send({ ...message, severity: 'resolved' }, pushover.config.parse(keys), {
      fetch: once,
    })
    expect(once.mock.calls).toHaveLength(1)
  })

  it('reads the API errors', async () => {
    const result = await pushover.test(pushover.config.parse(keys), {
      fetch: recorder(400, { status: 0, errors: ['user identifier is invalid'] }),
    })
    expect(result).toEqual({ ok: false, message: 'user identifier is invalid' })
    const ok = await pushover.test(pushover.config.parse(keys), {
      fetch: recorder(200, { status: 1 }),
    })
    expect(ok).toEqual({ ok: true })
  })

  it('draws a checkbox for repeat and two secret fields', () => {
    const fields = formFields(pushover)
    expect(fields.find((f) => f.key === 'repeat')).toMatchObject({
      type: 'boolean',
      default: false,
    })
    expect(fields.filter((f) => f.secret).map((f) => f.key)).toEqual(['appToken', 'userKey'])
  })
})

describe('PagerDuty', () => {
  const cfg = pagerduty.config.parse({ routingKey: 'r'.repeat(32) })

  it('opens one incident per emergency, keyed by the emergency', async () => {
    const fetchFn = recorder(202, { status: 'success' })
    await pagerduty.send(message, cfg, { fetch: fetchFn })
    expect(fetchFn.mock.calls).toHaveLength(2)
    const [url, init] = fetchFn.mock.calls[0] ?? []
    expect(url).toBe('https://events.pagerduty.com/v2/enqueue')
    expect(JSON.parse(init?.body as string)).toMatchObject({
      routing_key: 'r'.repeat(32),
      event_action: 'trigger',
      dedup_key: 'octadash-inc-1',
      client: 'Octadash',
      client_url: message.url,
      payload: {
        summary: 'Lumen Notes: Site is down',
        source: 'Lumen Notes',
        severity: 'critical',
        timestamp: '2026-12-16T04:00:00.000Z',
      },
    })
  })

  it('resolves the same keys, and skips the summary and messages with no emergency', () => {
    const resolved = pagerDutyEvents({ ...message, severity: 'resolved' }, 'k')
    expect(resolved).toEqual([
      { routing_key: 'k', event_action: 'resolve', dedup_key: 'octadash-inc-1' },
      { routing_key: 'k', event_action: 'resolve', dedup_key: 'octadash-inc-2' },
    ])
    expect(pagerDutyEvents({ ...message, type: 'summary' }, 'k')).toEqual([])
    expect(pagerDutyEvents({ ...message, items: undefined }, 'k')).toEqual([])
  })

  it('uses the EU address when asked, and its test resolves what it opened', async () => {
    const eu = pagerduty.config.parse({ routingKey: 'r'.repeat(32), eu: true })
    const fetchFn = recorder(202, { status: 'success' })
    expect(await pagerduty.test(eu, { fetch: fetchFn })).toEqual({ ok: true })
    const sent = fetchFn.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)])
    expect(sent[0]?.[0]).toBe('https://events.eu.pagerduty.com/v2/enqueue')
    expect(sent.map(([, body]) => body.event_action)).toEqual(['trigger', 'resolve'])
    expect(sent[0]?.[1].dedup_key).toBe(sent[1]?.[1].dedup_key)
  })

  it('says what PagerDuty refused', async () => {
    const result = await pagerduty.test(cfg, {
      fetch: recorder(400, { message: 'Event object is invalid', errors: ['Invalid routing key'] }),
    })
    expect(result).toEqual({ ok: false, message: 'Event object is invalid: Invalid routing key' })
  })
})
