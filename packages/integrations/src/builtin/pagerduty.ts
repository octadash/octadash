import { z } from 'zod'
import { defineNotification } from '../define'
import type { AlertMessage, AlertSeverity } from '../types'

const ENDPOINT = {
  us: 'https://events.pagerduty.com/v2/enqueue',
  eu: 'https://events.eu.pagerduty.com/v2/enqueue',
}

const config = z.object({
  /** A service's Events API v2 integration key (Service › Integrations › Events API V2). */
  routingKey: z.string().regex(/^[0-9a-z]{32}$/i, 'The 32-character integration key'),
  /** The PagerDuty account lives in the EU service region (its address ends in .eu.pagerduty.com). */
  eu: z.boolean().default(false),
})

type PagerDutyConfig = z.infer<typeof config>

const severityOf: Record<AlertSeverity, 'critical' | 'error' | 'warning' | 'info'> = {
  critical: 'critical',
  warning: 'warning',
  info: 'info',
  resolved: 'info',
}

/**
 * One PagerDuty event per emergency, keyed by its id, so PagerDuty opens and
 * resolves each one along with Octadash. A message with no emergencies in it
 * (the daily summary) is not sent: PagerDuty is for things to act on.
 */
export function pagerDutyEvents(message: AlertMessage, routingKey: string) {
  if (message.type === 'summary' || !message.items?.length) return []
  const resolve = message.severity === 'resolved'
  return message.items.map((item) => {
    const dedupKey = `octadash-${item.key}`
    if (resolve) return { routing_key: routingKey, event_action: 'resolve', dedup_key: dedupKey }
    return {
      routing_key: routingKey,
      event_action: 'trigger',
      dedup_key: dedupKey,
      client: 'Octadash',
      ...(message.url ? { client_url: message.url } : {}),
      payload: {
        summary: (item.product ? `${item.product}: ${item.title}` : item.title).slice(0, 1024),
        source: item.product ?? message.project?.name ?? 'Octadash',
        severity: severityOf[message.severity],
        timestamp: message.occurredAt.toISOString(),
        ...(item.product ? { component: item.product } : {}),
        custom_details: { details: message.body },
      },
      ...(message.url
        ? { links: [{ href: message.url, text: message.buttons?.open ?? 'Open' }] }
        : {}),
    }
  })
}

async function enqueue(
  cfg: PagerDutyConfig,
  event: unknown,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
) {
  const response = await fetchFn(ENDPOINT[cfg.eu ? 'eu' : 'us'], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
    signal,
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      message?: string
      errors?: string[]
    } | null
    throw new Error(
      [detail?.message, ...(detail?.errors ?? [])].filter(Boolean).join(': ') ||
        `PagerDuty answered ${response.status}`,
    )
  }
}

export const pagerduty = defineNotification({
  id: 'pagerduty',
  kind: 'notification',
  name: 'PagerDuty',
  description: {
    en: 'Opens a PagerDuty incident for each emergency and resolves it when Octadash does, so PagerDuty schedules and escalations take over.',
    'pt-BR':
      'Abre um incidente no PagerDuty para cada emergência e o resolve junto com o Octadash, para as escalas e escalonamentos do PagerDuty assumirem.',
  },
  docsUrl: 'https://docs.octadash.com/use/alert-channels#pagerduty',
  config,
  secretKeys: ['routingKey'],
  async test(cfg, ctx) {
    // A test opens an incident at "info" and resolves it at once.
    const dedupKey = `octadash-test-${Date.now()}`
    try {
      await enqueue(
        cfg,
        {
          routing_key: cfg.routingKey,
          event_action: 'trigger',
          dedup_key: dedupKey,
          client: 'Octadash',
          payload: { summary: 'Octadash: test message', source: 'Octadash', severity: 'info' },
        },
        ctx.fetch,
        ctx.signal,
      )
      await enqueue(
        cfg,
        { routing_key: cfg.routingKey, event_action: 'resolve', dedup_key: dedupKey },
        ctx.fetch,
        ctx.signal,
      )
      return { ok: true }
    } catch (error) {
      return { ok: false, message: (error as Error).message }
    }
  },
  async send(message, cfg, ctx) {
    for (const event of pagerDutyEvents(message, cfg.routingKey)) {
      await enqueue(cfg, event, ctx.fetch, ctx.signal)
    }
  },
})
