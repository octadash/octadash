import { z } from 'zod'
import { defineNotification } from '../define'
import type { AlertMessage, AlertSeverity } from '../types'

const config = z.object({
  /** A space's incoming webhook: Space › Apps & integrations › Webhooks. */
  webhookUrl: z
    .url()
    .regex(
      /^https:\/\/chat\.googleapis\.com\/v1\/spaces\//,
      'A Google Chat webhook URL (https://chat.googleapis.com/v1/spaces/…)',
    ),
})

const icon: Record<AlertSeverity, string> = {
  info: 'ℹ️',
  warning: '⚠️',
  critical: '🔴',
  resolved: '✅',
}

/** Google Chat's text format: *bold*, and links as <url|text>. */
function plain(text: string): string {
  return text.replaceAll('<', '‹').replaceAll('>', '›')
}

export function googleChatMessage(message: AlertMessage) {
  const lines = [`${icon[message.severity]} *${plain(message.title)}*`]
  if (message.project) lines.push(`_${plain(message.project.name)}_`)
  if (message.body) lines.push(plain(message.body))
  if (message.url) lines.push(`<${message.url}|${plain(message.buttons?.open ?? 'Open')}>`)
  return { text: lines.join('\n') }
}

async function post(url: string, payload: unknown, fetchFn: typeof fetch, signal?: AbortSignal) {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: string }
    } | null
    throw new Error(detail?.error?.message ?? `Google Chat answered ${response.status}`)
  }
}

export const googleChat = defineNotification({
  id: 'google-chat',
  kind: 'notification',
  name: 'Google Chat',
  description: {
    en: 'Posts alerts to a Google Chat space through its webhook.',
    'pt-BR': 'Publica os alertas em um espaço do Google Chat pelo webhook dele.',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#google-chat',
  config,
  secretKeys: ['webhookUrl'],
  async test(cfg, ctx) {
    try {
      await post(cfg.webhookUrl, { text: 'Octadash: test message' }, ctx.fetch, ctx.signal)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    await post(cfg.webhookUrl, googleChatMessage(message), ctx.fetch, ctx.signal)
  },
})
