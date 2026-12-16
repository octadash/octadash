import { z } from 'zod'
import { defineNotification } from '../define'
import type { AlertMessage, AlertSeverity } from '../types'

const config = z.object({
  /** ntfy.sh, or your own ntfy server. */
  server: z.url({ protocol: /^https?$/ }).default('https://ntfy.sh'),
  /** Anyone who knows a topic on ntfy.sh can read it: pick one nobody would guess. */
  topic: z.string().regex(/^[\w-]{1,64}$/, 'Letters, digits, - and _ only'),
  /** An access token, for a protected topic or your own server. */
  token: z.string().min(1).optional(),
})

/** ntfy priorities: 5 rings through Do Not Disturb on most phones, 3 is the default. */
const priority: Record<AlertSeverity, number> = {
  info: 3,
  warning: 4,
  critical: 5,
  resolved: 3,
}

/** ntfy turns these tags into emoji before the title. */
const tags: Record<AlertSeverity, string> = {
  info: 'information_source',
  warning: 'warning',
  critical: 'rotating_light',
  resolved: 'white_check_mark',
}

export function ntfyPayload(message: AlertMessage, topic: string) {
  const body = [message.project?.name, message.body].filter(Boolean).join('\n')
  const payload: Record<string, unknown> = {
    topic,
    title: message.title,
    message: body || message.title,
    priority: priority[message.severity],
    tags: [tags[message.severity]],
  }
  if (message.url) {
    payload.click = message.url
    payload.actions = [
      { action: 'view', label: message.buttons?.open ?? 'Open', url: message.url, clear: true },
    ]
  }
  return payload
}

async function publish(
  cfg: z.infer<typeof config>,
  payload: Record<string, unknown>,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.token) headers.authorization = `Bearer ${cfg.token}`
  // ntfy takes JSON at the server's root, with the topic inside.
  const response = await fetchFn(cfg.server.replace(/\/+$/, ''), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { error?: string } | null
    throw new Error(detail?.error ?? `ntfy answered ${response.status}`)
  }
}

export const ntfy = defineNotification({
  id: 'ntfy',
  kind: 'notification',
  name: 'ntfy',
  description: {
    en: 'Sends alerts as push notifications to your phone through ntfy (ntfy.sh or your own server).',
    'pt-BR':
      'Envia alertas como notificação no celular pelo ntfy (ntfy.sh ou o seu próprio servidor).',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#ntfy',
  config,
  secretKeys: ['token'],
  async test(cfg, ctx) {
    try {
      await publish(
        cfg,
        {
          topic: cfg.topic,
          title: 'Octadash',
          message: 'Octadash: test message',
          tags: ['octopus'],
        },
        ctx.fetch,
        ctx.signal,
      )
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    await publish(cfg, ntfyPayload(message, cfg.topic), ctx.fetch, ctx.signal)
  },
})
