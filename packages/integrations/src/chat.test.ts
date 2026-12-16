import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { chatButtons, discord, ntfy, slack, telegram } from './builtin'
import { discordMessage } from './builtin/discord'
import { ntfyPayload } from './builtin/ntfy'
import { slackMessage, slackSignature } from './builtin/slack'
import { setTelegramWebhook } from './builtin/telegram'
import { formFields } from './form'
import type { AlertMessage, ChatOutcome, ChatRequest } from './types'

const REF = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const labels = { take: "I'm on it", resolve: 'Resolved', open: 'Open in Octadash' }

const message: AlertMessage = {
  severity: 'critical',
  title: 'Site is down',
  body: 'Answered HTTP 503 <gateway>',
  project: { id: 'p1', name: 'Lumen Notes' },
  url: 'https://octa.example.com/p/lumen/uptime',
  occurredAt: new Date('2026-12-16T04:00:00Z'),
  buttons: { ...labels, ref: REF },
}

type Calls = { mock: { calls: [string, RequestInit][] } }
function recorder(answer: unknown = { ok: true, result: {} }) {
  return vi.fn(async () => Response.json(answer)) as unknown as typeof fetch & Calls
}
const bodyOf = (fetchFn: Calls, index = 0) =>
  JSON.parse(fetchFn.mock.calls[index]?.[1].body as string) as Record<string, unknown>

const done: ChatOutcome = { type: 'done', line: '✋ Ana is on it', left: ['resolve'], labels }

describe('slack', () => {
  const cfg = slack.config.parse({
    webhookUrl: 'https://hooks.slack.com/services/T1/B1/xyz',
    signingSecret: 'f'.repeat(32),
  })

  it('accepts only an incoming webhook URL', () => {
    expect(slack.config.safeParse({ webhookUrl: 'https://example.com/hook' }).success).toBe(false)
  })

  it('draws escaped blocks with the buttons only when the signing secret is set', () => {
    const on = slackMessage(message, true)
    expect(JSON.stringify(on.blocks)).toContain('&lt;gateway&gt;')
    const actions = on.blocks[1] as unknown as { elements: { action_id: string; value?: string }[] }
    expect(actions.elements.map((e) => e.action_id)).toEqual(['take', 'resolve', 'open'])
    expect(actions.elements[0]?.value).toBe(REF)
    const off = slackMessage(message, false)
    const links = off.blocks[1] as unknown as { elements: { action_id: string }[] }
    expect(links.elements.map((e) => e.action_id)).toEqual(['open'])
  })

  it('posts to the webhook', async () => {
    const fetchFn = recorder()
    await slack.send(message, cfg, { fetch: fetchFn })
    expect(fetchFn.mock.calls[0]?.[0]).toBe(cfg.webhookUrl)
    expect(bodyOf(fetchFn).text).toBe('Site is down · Lumen Notes')
  })

  function signed(payload: unknown, at = 1_765_857_600) {
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`
    const headers = new Headers({
      'x-slack-request-timestamp': String(at),
      'x-slack-signature': slackSignature(cfg.signingSecret as string, String(at), body),
    })
    return { headers, body, secret: '' }
  }
  const now = new Date(1_765_857_600_000)
  const click = {
    type: 'block_actions',
    user: { id: 'U1', name: 'ana' },
    team: { id: 'T1' },
    actions: [{ action_id: 'take', value: REF }],
    response_url: 'https://hooks.slack.com/actions/T1/1/abc',
    message: {
      text: 'Site is down',
      blocks: slackMessage(message, true).blocks,
    },
  }

  it('reads a signed press and refuses a forged or old one', () => {
    const read = chatButtons.slack?.read(signed(click), cfg as never, now)
    expect(read).toMatchObject({
      type: 'click',
      action: 'take',
      ref: REF,
      person: { id: 'T1:U1', name: 'ana' },
    })
    const forged = signed(click)
    forged.headers.set('x-slack-signature', `v0=${'0'.repeat(64)}`)
    expect(chatButtons.slack?.read(forged, cfg as never, now).type).toBe('invalid')
    const old = signed(click, 1_765_857_600 - 600)
    expect(chatButtons.slack?.read(old, cfg as never, now).type).toBe('invalid')
  })

  it('replaces the message: the line added, only Resolved and the link left', async () => {
    const read = chatButtons.slack?.read(signed(click), cfg as never, now) as Extract<
      ChatRequest,
      { type: 'click' }
    >
    const fetchFn = recorder()
    await chatButtons.slack?.reply(read, done, cfg as never, { fetch: fetchFn })
    expect(fetchFn.mock.calls[0]?.[0]).toBe(click.response_url)
    const body = bodyOf(fetchFn) as { replace_original: boolean; blocks: Record<string, unknown>[] }
    expect(body.replace_original).toBe(true)
    expect(JSON.stringify(body.blocks)).toContain('Ana is on it')
    const actions = body.blocks.at(-1) as { elements: { action_id: string }[] }
    expect(actions.elements.map((e) => e.action_id)).toEqual(['resolve', 'open'])
  })

  it('tells only the person when they must link their account', async () => {
    const read = chatButtons.slack?.read(signed(click), cfg as never, now) as Extract<
      ChatRequest,
      { type: 'click' }
    >
    const fetchFn = recorder()
    await chatButtons.slack?.reply(
      read,
      {
        type: 'private',
        text: 'Link first.',
        link: { url: 'https://octa.example.com/l', label: 'Link' },
      },
      cfg as never,
      { fetch: fetchFn },
    )
    expect(bodyOf(fetchFn)).toEqual({
      response_type: 'ephemeral',
      replace_original: false,
      text: 'Link first. <https://octa.example.com/l|Link>',
    })
  })
})

describe('discord', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex')
  const bot = discord.config.parse({
    botToken: 'x'.repeat(60),
    channelId: '123456789012345678',
    publicKey: raw,
  })

  it('needs a webhook URL, or a bot token and a channel', () => {
    expect(discord.config.safeParse({}).success).toBe(false)
    expect(discord.config.safeParse({ botToken: 'x'.repeat(60) }).success).toBe(false)
    expect(
      discord.config.safeParse({ webhookUrl: 'https://discord.com/api/webhooks/1/abc' }).success,
    ).toBe(true)
  })

  it('sends through the bot with buttons, and through a webhook without', async () => {
    const fetchFn = recorder()
    await discord.send(message, bot, { fetch: fetchFn })
    expect(fetchFn.mock.calls[0]?.[0]).toBe(
      'https://discord.com/api/v10/channels/123456789012345678/messages',
    )
    const sent = bodyOf(fetchFn) as { components: { components: { custom_id?: string }[] }[] }
    expect(sent.components[0]?.components.map((b) => b.custom_id)).toEqual([
      `take:${REF}`,
      `resolve:${REF}`,
      undefined,
    ])
    const hook = recorder()
    await discord.send(
      message,
      discord.config.parse({ webhookUrl: 'https://discord.com/api/webhooks/1/abc' }),
      { fetch: hook },
    )
    expect(bodyOf(hook).components).toBeUndefined()
    expect(discordMessage(message, false).components).toEqual([])
  })

  function signed(interaction: unknown) {
    const body = JSON.stringify(interaction)
    const timestamp = '1765857600'
    const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString('hex')
    return {
      headers: new Headers({
        'x-signature-ed25519': signature,
        'x-signature-timestamp': timestamp,
      }),
      body,
      secret: '',
    }
  }

  it('answers the ping Discord sends when the address is saved', async () => {
    const read = chatButtons.discord?.read(signed({ type: 1 }), bot as never, new Date())
    expect(read?.type).toBe('answer')
    if (read?.type === 'answer') expect(await read.response.json()).toEqual({ type: 1 })
  })

  it('reads a press, refuses a forged one, and updates the message', async () => {
    const interaction = {
      type: 3,
      data: { custom_id: `take:${REF}` },
      member: { user: { id: '42', username: 'ana', global_name: 'Ana' } },
      message: { content: '', ...discordMessage(message, true) },
    }
    const read = chatButtons.discord?.read(signed(interaction), bot as never, new Date())
    expect(read).toMatchObject({
      type: 'click',
      action: 'take',
      ref: REF,
      person: { id: '42', name: 'Ana' },
    })
    const forged = signed(interaction)
    forged.body = forged.body.replace('take', 'resolve')
    expect(chatButtons.discord?.read(forged, bot as never, new Date()).type).toBe('invalid')

    const response = await chatButtons.discord?.reply(
      read as Extract<ChatRequest, { type: 'click' }>,
      done,
      bot as never,
      { fetch: recorder() },
    )
    const answer = (await response?.json()) as {
      type: number
      data: {
        content: string
        components: { components: { custom_id?: string; url?: string }[] }[]
      }
    }
    expect(answer.type).toBe(7)
    expect(answer.data.content).toBe('✋ Ana is on it')
    expect(answer.data.components[0]?.components.map((b) => b.custom_id ?? b.url)).toEqual([
      `resolve:${REF}`,
      message.url,
    ])
  })

  it('answers privately when the person must link first', async () => {
    const read = chatButtons.discord?.read(
      signed({
        type: 3,
        data: { custom_id: `resolve:${REF}` },
        user: { id: '42', username: 'ana' },
      }),
      bot as never,
      new Date(),
    ) as Extract<ChatRequest, { type: 'click' }>
    const response = await chatButtons.discord?.reply(
      read,
      {
        type: 'private',
        text: 'Link first.',
        link: { url: 'https://octa.example.com/l', label: 'Link' },
      },
      bot as never,
      { fetch: recorder() },
    )
    expect(await response?.json()).toMatchObject({
      type: 4,
      data: { flags: 64, content: 'Link first.' },
    })
  })
})

describe('telegram buttons', () => {
  const cfg = telegram.config.parse({ botToken: '123:abc', chatId: '-100', buttons: true })

  it('keeps old channels without buttons', () => {
    expect(telegram.config.parse({ botToken: '123:abc', chatId: '-100' }).buttons).toBe(false)
    expect(formFields(telegram).find((f) => f.key === 'buttons')?.type).toBe('boolean')
  })

  it('adds the keyboard when the channel has buttons on', async () => {
    const fetchFn = recorder()
    await telegram.send(message, cfg, { fetch: fetchFn })
    expect(bodyOf(fetchFn).reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "I'm on it", callback_data: `take:${REF}` },
          { text: 'Resolved', callback_data: `resolve:${REF}` },
        ],
        [{ text: 'Open in Octadash', url: message.url }],
      ],
    })
    const off = recorder()
    await telegram.send(message, { ...cfg, buttons: false }, { fetch: off })
    expect(bodyOf(off).reply_markup).toBeUndefined()
  })

  it('points the bot at Octadash with a secret', async () => {
    const fetchFn = recorder({ ok: true, result: true })
    await setTelegramWebhook('123:abc', 'https://octa.example.com/api/chat/telegram/c1', 's3cret', {
      fetch: fetchFn,
    })
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.telegram.org/bot123:abc/setWebhook')
    expect(bodyOf(fetchFn)).toMatchObject({ secret_token: 's3cret' })
  })

  const update = {
    callback_query: {
      id: 'q1',
      from: { id: 7, first_name: 'Ana', last_name: 'Lima' },
      data: `take:${REF}`,
      message: {
        message_id: 9,
        chat: { id: -100 },
        text: 'Site is down',
        entities: [{ type: 'bold', offset: 0, length: 12 }],
        reply_markup: { inline_keyboard: [[{ text: 'Open in Octadash', url: message.url }]] },
      },
    },
  }
  const request = (body: unknown, secret = 's3cret') => ({
    headers: new Headers({ 'x-telegram-bot-api-secret-token': 's3cret' }),
    body: JSON.stringify(body),
    secret,
  })

  it('reads a press only with the secret', () => {
    expect(chatButtons.telegram?.read(request(update), cfg as never, new Date())).toMatchObject({
      type: 'click',
      action: 'take',
      ref: REF,
      person: { id: '7', name: 'Ana Lima' },
    })
    expect(
      chatButtons.telegram?.read(request(update, 'other'), cfg as never, new Date()).type,
    ).toBe('invalid')
    const start = {
      message: {
        chat: { id: 7, type: 'private' },
        from: { id: 7, first_name: 'Ana' },
        text: '/start link',
      },
    }
    expect(chatButtons.telegram?.read(request(start), cfg as never, new Date())).toMatchObject({
      type: 'start',
      person: { id: '7', name: 'Ana' },
    })
  })

  it('edits the message keeping its formatting, and answers the press', async () => {
    const read = chatButtons.telegram?.read(request(update), cfg as never, new Date()) as Extract<
      ChatRequest,
      { type: 'click' }
    >
    const fetchFn = recorder()
    await chatButtons.telegram?.reply(read, done, cfg as never, { fetch: fetchFn })
    const methods = fetchFn.mock.calls.map(([url]) => url.split('/').at(-1))
    expect(methods).toEqual(['answerCallbackQuery', 'editMessageText'])
    expect(bodyOf(fetchFn, 1)).toMatchObject({
      text: 'Site is down\n\n✋ Ana is on it',
      entities: update.callback_query.message.entities,
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Resolved', callback_data: `resolve:${REF}` }],
          [{ text: 'Open in Octadash', url: message.url }],
        ],
      },
    })
  })

  it('sends someone not linked yet to a private chat with the bot', async () => {
    const read = chatButtons.telegram?.read(request(update), cfg as never, new Date()) as Extract<
      ChatRequest,
      { type: 'click' }
    >
    const fetchFn = vi.fn(async (url: string) =>
      Response.json({ ok: true, result: url.endsWith('getMe') ? { username: 'octa_bot' } : true }),
    ) as unknown as typeof fetch & Calls
    await chatButtons.telegram?.reply(
      read,
      {
        type: 'private',
        text: 'Link first.',
        link: { url: 'https://octa.example.com/l', label: 'Link' },
      },
      cfg as never,
      { fetch: fetchFn },
    )
    expect(bodyOf(fetchFn, 1)).toEqual({
      callback_query_id: 'q1',
      url: 'https://t.me/octa_bot?start=link',
    })
  })
})

describe('ntfy', () => {
  it('publishes JSON at the server root with priority and a link', async () => {
    const cfg = ntfy.config.parse({ topic: 'octa-alerts-x7', token: 'tk_1' })
    expect(cfg.server).toBe('https://ntfy.sh')
    const fetchFn = recorder()
    await ntfy.send(message, cfg, { fetch: fetchFn })
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://ntfy.sh')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tk_1')
    expect(JSON.parse(init.body as string)).toEqual(ntfyPayload(message, 'octa-alerts-x7'))
    expect(ntfyPayload(message, 't')).toMatchObject({
      priority: 5,
      click: message.url,
      message: 'Lumen Notes\nAnswered HTTP 503 <gateway>',
    })
    expect(ntfy.config.safeParse({ topic: 'has space' }).success).toBe(false)
  })
})
