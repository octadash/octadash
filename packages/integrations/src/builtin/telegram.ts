import { z } from 'zod'
import { defineNotification } from '../define'
import type {
  AlertMessage,
  AlertSeverity,
  ChatAction,
  ChatButtonLabels,
  ChatButtons,
  ChatRequest,
} from '../types'

const config = z.object({
  botToken: z.string().regex(/^\d+:[\w-]+$/, 'Bot token from @BotFather, e.g. 123456:ABC-DEF'),
  chatId: z.string().min(1),
  /** Topic id for group chats with topics enabled. */
  threadId: z.string().optional(),
  /**
   * "I'm on it" and "Resolved" under each emergency. Octadash then receives
   * the bot's updates (a webhook), so use a bot made only for Octadash.
   */
  buttons: z.boolean().default(false),
})

type TelegramConfig = z.infer<typeof config>

const icon: Record<AlertSeverity, string> = {
  info: 'ℹ️',
  warning: '⚠️',
  critical: '🔴',
  resolved: '✅',
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function telegramText(message: AlertMessage): string {
  const lines = [`${icon[message.severity]} <b>${escapeHtml(message.title)}</b>`]
  if (message.project) lines.push(escapeHtml(message.project.name))
  lines.push('', escapeHtml(message.body))
  if (message.url) lines.push('', message.url)
  return lines.join('\n')
}

interface InlineButton {
  text: string
  callback_data?: string
  url?: string
}

/** Telegram opens only https links from a button; a panel on http keeps its link in the text. */
const linkable = (url: string | undefined) => Boolean(url?.startsWith('https://'))

function keyboard(
  labels: ChatButtonLabels,
  url: string | undefined,
  ref: string | undefined,
  left: ChatAction[],
): { inline_keyboard: InlineButton[][] } {
  const row: InlineButton[] = []
  if (ref && left.includes('take')) row.push({ text: labels.take, callback_data: `take:${ref}` })
  if (ref && left.includes('resolve')) {
    row.push({ text: labels.resolve, callback_data: `resolve:${ref}` })
  }
  const rows = row.length > 0 ? [row] : []
  if (url && linkable(url)) rows.push([{ text: labels.open, url }])
  return { inline_keyboard: rows }
}

/** Calls a Bot API method and returns its result, or throws Telegram's own words. */
export async function telegramApi<T = unknown>(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetchFn(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const answer = (await response.json().catch(() => null)) as {
    ok?: boolean
    description?: string
    error_code?: number
    result?: T
  } | null
  if (!response.ok || !answer?.ok) {
    throw Object.assign(new Error(answer?.description ?? `Telegram answered ${response.status}`), {
      status: answer?.error_code ?? response.status,
    })
  }
  return answer.result as T
}

async function callTelegram(
  cfg: TelegramConfig,
  text: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
  replyMarkup?: { inline_keyboard: InlineButton[][] },
) {
  return telegramApi<{ message_id: number; chat: { id: number | string } }>(
    cfg.botToken,
    'sendMessage',
    {
      chat_id: cfg.chatId,
      message_thread_id: cfg.threadId ? Number(cfg.threadId) : undefined,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: replyMarkup && replyMarkup.inline_keyboard.length > 0 ? replyMarkup : undefined,
    },
    fetchFn,
    signal,
  )
}

export const telegram = defineNotification({
  id: 'telegram',
  kind: 'notification',
  name: 'Telegram',
  description: {
    en: 'Sends alerts to a Telegram chat, group or channel through your bot.',
    'pt-BR': 'Envia alertas para um chat, grupo ou canal do Telegram pelo seu bot.',
  },
  docsUrl: 'https://core.telegram.org/bots#how-do-i-create-a-bot',
  config,
  secretKeys: ['botToken'],
  async test(cfg, ctx) {
    try {
      await callTelegram(cfg, 'Octadash: test message', ctx.fetch, ctx.signal)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    const markup =
      message.buttons && cfg.buttons
        ? keyboard(message.buttons, message.url, message.buttons.ref, ['take', 'resolve'])
        : undefined
    const sent = await callTelegram(cfg, telegramText(message), ctx.fetch, ctx.signal, markup)
    // A message with buttons can follow its emergency: remember where it is.
    if (markup && message.buttons?.ref && sent?.message_id) {
      return `${sent.chat?.id ?? cfg.chatId}:${sent.message_id}`
    }
  },
})

/**
 * Points the bot's updates at Octadash, so button presses arrive. Telegram
 * sends `secret` back in a header on every update, which is how Octadash
 * knows the update came from Telegram.
 */
export async function setTelegramWebhook(
  botToken: string,
  url: string,
  secret: string,
  ctx: { fetch: typeof fetch; signal?: AbortSignal },
) {
  await telegramApi(
    botToken,
    'setWebhook',
    { url, secret_token: secret, allowed_updates: ['callback_query', 'message'] },
    ctx.fetch,
    ctx.signal,
  )
}

/** Gives the bot's updates back (buttons off), so "Find it for me" works again. */
export async function deleteTelegramWebhook(
  botToken: string,
  ctx: { fetch: typeof fetch; signal?: AbortSignal },
) {
  await telegramApi(botToken, 'deleteWebhook', {}, ctx.fetch, ctx.signal)
}

interface TelegramFrom {
  id: number
  first_name?: string
  last_name?: string
  username?: string
}

interface TelegramCallbackUpdate {
  callback_query?: {
    id: string
    from: TelegramFrom
    data?: string
    message?: {
      message_id: number
      chat: { id: number }
      text?: string
      entities?: unknown[]
      reply_markup?: { inline_keyboard?: InlineButton[][] }
    }
  }
  message?: { chat: { id: number; type: string }; from?: TelegramFrom; text?: string }
}

const nameOf = (from: TelegramFrom) =>
  [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || String(from.id)

function sameSecret(a: string, b: string) {
  if (a.length !== b.length || a.length === 0) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** The link button of the message, to keep it after the others go. */
function openUrl(markup: { inline_keyboard?: InlineButton[][] } | undefined) {
  return markup?.inline_keyboard?.flat().find((button) => button.url)?.url
}

export const telegramButtons: ChatButtons<TelegramConfig> = {
  enabled: (cfg) => cfg.buttons,
  read({ headers, body, secret }) {
    if (!sameSecret(headers.get('x-telegram-bot-api-secret-token') ?? '', secret)) {
      return { type: 'invalid' }
    }
    let update: TelegramCallbackUpdate | null = null
    try {
      update = JSON.parse(body) as TelegramCallbackUpdate
    } catch {
      update = null
    }
    const ok = new Response(null, { status: 200 })
    const query = update?.callback_query
    if (query) {
      const [action, ref] = (query.data ?? '').split(':')
      if ((action !== 'take' && action !== 'resolve') || !ref)
        return { type: 'answer', response: ok }
      return {
        type: 'click',
        action,
        ref,
        person: { id: String(query.from.id), name: nameOf(query.from) },
        raw: update,
      } satisfies ChatRequest
    }
    const message = update?.message
    if (message?.chat.type === 'private' && message.from && message.text?.startsWith('/start')) {
      return {
        type: 'start',
        person: { id: String(message.from.id), name: nameOf(message.from) },
        raw: update,
      }
    }
    return { type: 'answer', response: ok }
  },
  async reply(request, outcome, cfg, ctx) {
    const update = request.raw as TelegramCallbackUpdate
    const query = update.callback_query
    const call = (method: string, body: Record<string, unknown>) =>
      telegramApi(cfg.botToken, method, body, ctx.fetch, ctx.signal)
    try {
      if (request.type === 'start') {
        if (outcome.type === 'private') {
          const button = outcome.link && linkable(outcome.link.url)
          await call('sendMessage', {
            chat_id: Number(request.person.id),
            text: outcome.link && !button ? `${outcome.text}\n${outcome.link.url}` : outcome.text,
            link_preview_options: { is_disabled: true },
            reply_markup:
              outcome.link && button
                ? { inline_keyboard: [[{ text: outcome.link.label, url: outcome.link.url }]] }
                : undefined,
          })
        }
      } else if (query) {
        if (outcome.type === 'private') {
          if (outcome.link) {
            // A press in a group cannot answer with a private link: the bot opens
            // its own chat with the person, who presses Start to get it there.
            const me = await call('getMe', {}).catch(() => null)
            const username = (me as { username?: string } | null)?.username
            await call(
              'answerCallbackQuery',
              username
                ? { callback_query_id: query.id, url: `https://t.me/${username}?start=link` }
                : { callback_query_id: query.id, text: outcome.text, show_alert: true },
            )
          } else {
            await call('answerCallbackQuery', {
              callback_query_id: query.id,
              text: outcome.text.slice(0, 200),
              show_alert: true,
            })
          }
        } else {
          await call('answerCallbackQuery', { callback_query_id: query.id })
          const message = query.message
          if (message) {
            const ref = request.type === 'click' ? request.ref : undefined
            await call('editMessageText', {
              chat_id: message.chat.id,
              message_id: message.message_id,
              text: `${message.text ?? ''}\n\n${outcome.line}`.slice(0, 4096),
              entities: message.entities,
              link_preview_options: { is_disabled: true },
              reply_markup: keyboard(
                outcome.labels,
                openUrl(message.reply_markup),
                ref,
                outcome.left,
              ),
            })
          }
        }
      }
    } catch {
      // The action already happened; a message Telegram would not edit changes nothing.
    }
    return new Response(null, { status: 200 })
  },
  async edit(sent, message, state, cfg, ctx) {
    const at = sent.lastIndexOf(':')
    if (at <= 0) return
    await telegramApi(
      cfg.botToken,
      'editMessageText',
      {
        chat_id: sent.slice(0, at),
        message_id: Number(sent.slice(at + 1)),
        text: `${telegramText(message)}\n\n${escapeHtml(state.line)}`.slice(0, 4096),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: message.buttons
          ? keyboard(message.buttons, message.url, message.buttons.ref, state.left)
          : undefined,
      },
      ctx.fetch,
      ctx.signal,
    )
  },
}

export interface TelegramChat {
  id: string
  title: string
  kind: 'private' | 'group' | 'channel'
  /** Topic of a group with topics, when the message came from one. */
  threadId?: string
  threadTitle?: string
}

interface TelegramUpdate {
  message?: TelegramUpdateMessage
  channel_post?: TelegramUpdateMessage
  my_chat_member?: { chat: TelegramUpdateChat }
}
interface TelegramUpdateChat {
  id: number
  type: string
  title?: string
  first_name?: string
  last_name?: string
  username?: string
}
interface TelegramUpdateMessage {
  chat: TelegramUpdateChat
  message_thread_id?: number
  is_topic_message?: boolean
  reply_to_message?: { forum_topic_created?: { name?: string } }
}

/**
 * The chats that wrote to the bot recently (getUpdates keeps about 24 hours),
 * newest first, so "Find it for me" fills the chat ID and nobody has to open
 * api.telegram.org. Fails when the bot has a webhook set: Telegram then keeps
 * no updates to read.
 */
export async function findTelegramChats(
  botToken: string,
  ctx: { fetch: typeof fetch; signal?: AbortSignal },
): Promise<{ ok: true; chats: TelegramChat[] } | { ok: false; message: string }> {
  if (!/^\d+:[\w-]+$/.test(botToken)) return { ok: false, message: 'invalid-token' }
  const response = await ctx.fetch(`https://api.telegram.org/bot${botToken}/getUpdates`, {
    signal: ctx.signal,
  })
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean
    description?: string
    result?: TelegramUpdate[]
  } | null
  if (!response.ok || !body?.ok) {
    return { ok: false, message: body?.description ?? `HTTP ${response.status}` }
  }
  const found = new Map<string, TelegramChat>()
  for (const update of [...(body.result ?? [])].reverse()) {
    const message = update.message ?? update.channel_post
    const chat = message?.chat ?? update.my_chat_member?.chat
    if (!chat) continue
    const threadId =
      message?.is_topic_message && message.message_thread_id
        ? String(message.message_thread_id)
        : undefined
    const key = `${chat.id}:${threadId ?? ''}`
    if (found.has(key)) continue
    found.set(key, {
      id: String(chat.id),
      title:
        chat.title ??
        ([chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || ''),
      kind: chat.type === 'private' ? 'private' : chat.type === 'channel' ? 'channel' : 'group',
      threadId,
      threadTitle: message?.reply_to_message?.forum_topic_created?.name,
    })
  }
  return { ok: true, chats: [...found.values()] }
}
