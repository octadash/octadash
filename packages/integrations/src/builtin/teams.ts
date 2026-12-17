import { z } from 'zod'
import { defineNotification } from '../define'
import type { AlertMessage, AlertSeverity } from '../types'

const config = z.object({
  /**
   * The address of a Teams workflow made from "Post to a channel when a
   * webhook request is received" (Power Automate). Office 365 connectors are
   * retired, so this is the way Teams takes messages from outside.
   */
  webhookUrl: z.url({ protocol: /^https$/ }),
})

/** Adaptive Card colors for the title. */
const color: Record<AlertSeverity, string> = {
  info: 'Accent',
  warning: 'Warning',
  critical: 'Attention',
  resolved: 'Good',
}

const icon: Record<AlertSeverity, string> = {
  info: 'ℹ️',
  warning: '⚠️',
  critical: '🔴',
  resolved: '✅',
}

/** The workflow's body: a message with one Adaptive Card (version 1.4, the one Teams draws). */
export function teamsMessage(message: AlertMessage) {
  const body: Record<string, unknown>[] = [
    {
      type: 'TextBlock',
      text: `${icon[message.severity]} ${message.title}`,
      weight: 'Bolder',
      size: 'Medium',
      color: color[message.severity],
      wrap: true,
    },
  ]
  if (message.project) {
    body.push({ type: 'TextBlock', text: message.project.name, isSubtle: true, spacing: 'None' })
  }
  if (message.body) body.push({ type: 'TextBlock', text: message.body, wrap: true })
  const card: Record<string, unknown> = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    body,
  }
  if (message.url) {
    card.actions = [
      { type: 'Action.OpenUrl', title: message.buttons?.open ?? 'Open', url: message.url },
    ]
  }
  return {
    type: 'message',
    attachments: [
      { contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card },
    ],
  }
}

async function post(url: string, payload: unknown, fetchFn: typeof fetch, signal?: AbortSignal) {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  // The workflow answers 202 Accepted; anything else is a broken or disabled flow.
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: string }
    } | null
    throw new Error(detail?.error?.message ?? `Teams answered ${response.status}`)
  }
}

export const teams = defineNotification({
  id: 'teams',
  kind: 'notification',
  name: 'Microsoft Teams',
  description: {
    en: 'Posts alerts to a Teams channel through a workflow made from the "Post to a channel when a webhook request is received" template.',
    'pt-BR':
      'Publica os alertas em um canal do Teams por um fluxo feito do modelo "Post to a channel when a webhook request is received".',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#microsoft-teams',
  config,
  secretKeys: ['webhookUrl'],
  async test(cfg, ctx) {
    try {
      await post(
        cfg.webhookUrl,
        teamsMessage({
          severity: 'info',
          title: 'Octadash: test message',
          body: 'Alerts will arrive here.',
          occurredAt: new Date(),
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
    await post(cfg.webhookUrl, teamsMessage(message), ctx.fetch, ctx.signal)
  },
})
