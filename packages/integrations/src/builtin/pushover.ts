import { z } from 'zod'
import { defineNotification } from '../define'
import type { AlertMessage, AlertSeverity } from '../types'

const API = 'https://api.pushover.net/1'

const config = z.object({
  /** The application's API token (Pushover › Your Applications › Create an Application). */
  appToken: z.string().regex(/^[A-Za-z0-9]{30}$/, 'The 30-character application token'),
  /** Your user key, or a delivery group's key, from the Pushover dashboard. */
  userKey: z.string().regex(/^[A-Za-z0-9]{30}$/, 'The 30-character user or group key'),
  /** Emergencies repeat every minute until someone acknowledges them in the app (priority 2). */
  repeat: z.boolean().default(false),
})

type PushoverConfig = z.infer<typeof config>

/** The tag an emergency's repeating notifications carry. */
export const tagOf = (key: string) => `octadash-${key}`

/** Pushover priorities: 1 rings through quiet hours, 2 repeats until acknowledged. */
function priorityOf(severity: AlertSeverity, cfg: PushoverConfig): number {
  if (severity === 'critical') return cfg.repeat ? 2 : 1
  if (severity === 'warning') return 0
  return severity === 'info' ? 0 : -1
}

export function pushoverForm(message: AlertMessage, cfg: PushoverConfig) {
  const form = new URLSearchParams({
    token: cfg.appToken,
    user: cfg.userKey,
    // Pushover cuts titles at 250 and messages at 1024 characters.
    title: message.title.slice(0, 250),
    message:
      [message.project?.name, message.body].filter(Boolean).join('\n').slice(0, 1024) ||
      message.title.slice(0, 1024),
    priority: String(priorityOf(message.severity, cfg)),
    timestamp: String(Math.floor(message.occurredAt.getTime() / 1000)),
  })
  if (form.get('priority') === '2') {
    form.set('retry', '60')
    form.set('expire', '3600')
    // One tag per emergency: when Octadash resolves it, its retries stop.
    if (message.items?.length) form.set('tags', message.items.map((i) => tagOf(i.key)).join(','))
  }
  if (message.url) {
    form.set('url', message.url)
    form.set('url_title', message.buttons?.open ?? 'Open')
  }
  return form
}

async function call(
  path: string,
  form: URLSearchParams,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
) {
  const response = await fetchFn(`${API}/${path}`, { method: 'POST', body: form, signal })
  const data = (await response.json().catch(() => null)) as {
    status?: number
    errors?: string[]
  } | null
  if (!response.ok || data?.status !== 1) {
    throw new Error(data?.errors?.join(' ') || `Pushover answered ${response.status}`)
  }
}

export const pushover = defineNotification({
  id: 'pushover',
  kind: 'notification',
  name: 'Pushover',
  description: {
    en: 'Sends alerts as push notifications to your phone through Pushover; emergencies can repeat until acknowledged.',
    'pt-BR':
      'Envia alertas como notificação no celular pelo Pushover; emergências podem repetir até alguém confirmar.',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#pushover',
  config,
  secretKeys: ['appToken', 'userKey'],
  async test(cfg, ctx) {
    try {
      await call(
        'messages.json',
        new URLSearchParams({
          token: cfg.appToken,
          user: cfg.userKey,
          title: 'Octadash',
          message: 'Octadash: test message',
        }),
        ctx.fetch,
        ctx.signal,
      )
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    // Emergencies that repeat until acknowledged stop repeating once resolved.
    if (message.severity === 'resolved' && cfg.repeat) {
      for (const item of message.items ?? []) {
        await call(
          `receipts/cancel_by_tag/${encodeURIComponent(tagOf(item.key))}.json`,
          new URLSearchParams({ token: cfg.appToken }),
          ctx.fetch,
          ctx.signal,
        )
      }
    }
    await call('messages.json', pushoverForm(message, cfg), ctx.fetch, ctx.signal)
  },
})
