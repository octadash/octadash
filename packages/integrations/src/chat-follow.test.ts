import { describe, expect, it, vi } from 'vitest'
import { chatButtons, discord, telegram } from './builtin'
import { reachPeople } from './person'
import type { AlertMessage } from './types'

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
function recorder(answer: unknown) {
  return vi.fn(async () => Response.json(answer)) as unknown as typeof fetch & Calls
}
const bodyOf = (fetchFn: Calls, index = 0) =>
  JSON.parse(fetchFn.mock.calls[index]?.[1].body as string) as Record<string, unknown>

describe('Telegram messages follow their emergency', () => {
  const cfg = telegram.config.parse({ botToken: '123:abc', chatId: '-100200', buttons: true })

  it('answers where the message is, only when it has buttons', async () => {
    const fetchFn = recorder({ ok: true, result: { message_id: 42, chat: { id: -100200 } } })
    expect(await telegram.send(message, cfg, { fetch: fetchFn })).toBe('-100200:42')
    const plain = { ...message, buttons: { ...labels } }
    expect(await telegram.send(plain, cfg, { fetch: fetchFn })).toBeUndefined()
    const off = telegram.config.parse({ botToken: '123:abc', chatId: '-100200' })
    expect(await telegram.send(message, off, { fetch: fetchFn })).toBeUndefined()
  })

  it('edits the message with the new line and only the buttons that still apply', async () => {
    const fetchFn = recorder({ ok: true, result: {} })
    await chatButtons.telegram?.edit?.(
      '-100200:42',
      message,
      { line: '✋ Ana is on it', left: ['resolve'] },
      cfg as never,
      { fetch: fetchFn },
    )
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.telegram.org/bot123:abc/editMessageText')
    const body = bodyOf(fetchFn) as {
      chat_id: string
      message_id: number
      text: string
      reply_markup: { inline_keyboard: { callback_data?: string; url?: string }[][] }
    }
    expect(body.chat_id).toBe('-100200')
    expect(body.message_id).toBe(42)
    expect(body.text.endsWith('\n\n✋ Ana is on it')).toBe(true)
    expect(body.text).toContain('&lt;gateway&gt;')
    expect(body.reply_markup.inline_keyboard[0]?.map((b) => b.callback_data)).toEqual([
      `resolve:${REF}`,
    ])
    expect(body.reply_markup.inline_keyboard[1]?.[0]?.url).toBe(message.url)
  })
})

describe('Discord messages follow their emergency', () => {
  const bot = discord.config.parse({
    botToken: 'x'.repeat(60),
    channelId: '123456789012345678',
    publicKey: 'a'.repeat(64),
  })

  it('answers the message id from the bot', async () => {
    const fetchFn = recorder({ id: '999', channel_id: '123456789012345678' })
    expect(await discord.send(message, bot, { fetch: fetchFn })).toBe('999')
  })

  it('patches the message: the line on top, the embed kept, buttons gone when over', async () => {
    const fetchFn = recorder({ id: '999' })
    await chatButtons.discord?.edit?.(
      '999',
      message,
      { line: '✅ Ana marked it resolved', left: [] },
      bot as never,
      { fetch: fetchFn },
    )
    const [url, init] = fetchFn.mock.calls[0] ?? []
    expect(url).toBe('https://discord.com/api/v10/channels/123456789012345678/messages/999')
    expect(init?.method).toBe('PATCH')
    const body = bodyOf(fetchFn) as {
      content: string
      embeds: { title: string }[]
      components: { components: { custom_id?: string; url?: string }[] }[]
    }
    expect(body.content).toBe('✅ Ana marked it resolved')
    expect(body.embeds[0]?.title).toBe('🔴 Site is down')
    expect(body.components[0]?.components).toEqual([expect.objectContaining({ url: message.url })])
  })

  it('Slack has nothing to edit with: its incoming webhook keeps no message', () => {
    expect(chatButtons.slack?.edit).toBeUndefined()
  })
})

describe('personal channels', () => {
  it('give each chat message its own id, and say where it went', async () => {
    let n = 0
    const fetchFn = recorder({ ok: true, result: { message_id: 7, chat: { id: 55 } } })
    const deliveries = await reachPeople(
      [
        {
          userId: 'u1',
          email: null,
          channels: [
            {
              id: 'c1',
              integration: 'telegram',
              config: { botToken: '1:a', chatId: '55', buttons: true },
            },
            {
              id: 'c2',
              integration: 'telegram',
              config: { botToken: '1:a', chatId: '55', buttons: true },
            },
          ],
        },
      ],
      { ...message, buttons: { ...labels } },
      { emailChannel: null, fetch: fetchFn, timeoutMs: 1000, newId: () => `id-${++n}` },
    )
    expect(deliveries.map((d) => [d.channelId, d.id, d.sent])).toEqual([
      ['c1', 'id-1', '55:7'],
      ['c2', 'id-2', '55:7'],
    ])
    const sent = fetchFn.mock.calls.map((_, i) => bodyOf(fetchFn, i)) as {
      reply_markup: { inline_keyboard: { callback_data?: string }[][] }
    }[]
    expect(sent.map((b) => b.reply_markup.inline_keyboard[0]?.[0]?.callback_data)).toEqual([
      'take:id-1',
      'take:id-2',
    ])
  })
})
