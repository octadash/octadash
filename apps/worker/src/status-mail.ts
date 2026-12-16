import type { Logger } from '@octadash/core'
import {
  type ChannelRow,
  type Db,
  expandStatusNotifications,
  recordStatusDelivery,
  type StatusDelivery,
  takeStatusDeliveries,
} from '@octadash/db'
import { isEmailIntegration, sendDirectEmail } from '@octadash/integrations'
import { channelConfig } from './alerts'

/**
 * E-mails to the subscribers of status pages: an incident update or a new
 * maintenance window, in the page's language, from the page's email channel,
 * with the link to leave in the text and as `List-Unsubscribe` (one click).
 */

type Locale = 'en' | 'pt-BR'

const TEXT = {
  en: {
    state: {
      investigating: 'Investigating',
      identified: 'Identified',
      monitoring: 'Monitoring',
      resolved: 'Resolved',
    },
    affects: 'Affects',
    maintenance: 'Scheduled maintenance',
    when: 'When',
    repeat: { daily: 'Repeats every day.', weekly: 'Repeats every week.' },
    to: 'to',
    page: 'Status page',
    why: (title: string) => `You get this e-mail because you subscribed to ${title}.`,
    leave: 'Unsubscribe',
  },
  'pt-BR': {
    state: {
      investigating: 'Investigando',
      identified: 'Causa encontrada',
      monitoring: 'Acompanhando',
      resolved: 'Resolvido',
    },
    affects: 'Afeta',
    maintenance: 'Manutenção programada',
    when: 'Quando',
    repeat: { daily: 'Repete todo dia.', weekly: 'Repete toda semana.' },
    to: 'até',
    page: 'Página de status',
    why: (title: string) => `Você recebe este e-mail porque assinou ${title}.`,
    leave: 'Cancelar inscrição',
  },
} as const

/** Where the page lives: its own domain, or its path on the panel. */
export function statusPageUrl(page: { slug: string; domain: string | null }, panelUrl: string) {
  return page.domain
    ? `https://${page.domain}`
    : `${panelUrl.replace(/\/$/, '')}/status/${page.slug}`
}

export function statusMail(delivery: StatusDelivery, panelUrl: string) {
  const locale: Locale = delivery.page.locale === 'pt-BR' ? 'pt-BR' : 'en'
  const t = TEXT[locale]
  const base = panelUrl.replace(/\/$/, '')
  const manage = `${base}/status-subscription/${delivery.token}`
  const oneClick = `${base}/api/status-unsubscribe/${delivery.token}`
  const lines: string[] = []
  let subject: string
  if (delivery.incident) {
    const i = delivery.incident
    subject = `[${delivery.page.title}] ${i.title}: ${t.state[i.state]}`
    lines.push(`${t.state[i.state]}: ${i.title}`, '', i.body)
    if (i.systems.length > 0) lines.push('', `${t.affects}: ${i.systems.join(', ')}`)
  } else if (delivery.maintenance) {
    const m = delivery.maintenance
    const format = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: m.timeZone,
      timeZoneName: 'short',
    })
    subject = `[${delivery.page.title}] ${t.maintenance}: ${m.title}`
    lines.push(
      `${t.maintenance}: ${m.title}`,
      '',
      `${t.when}: ${format.format(m.startsAt)} ${t.to} ${format.format(m.endsAt)}`,
    )
    if (m.repeat) lines.push(t.repeat[m.repeat])
    if (m.body) lines.push('', m.body)
  } else {
    subject = `[${delivery.page.title}]`
  }
  lines.push(
    '',
    `${t.page}: ${statusPageUrl(delivery.page, panelUrl)}`,
    '',
    '--',
    t.why(delivery.page.title),
    `${t.leave}: ${manage}`,
  )
  return {
    subject,
    text: lines.join('\n'),
    headers: {
      'List-Unsubscribe': `<${oneClick}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
}

/** Sends up to this many e-mails a minute, so a big page does not hold the worker. */
const BATCH = 100
const SEND_TIMEOUT_MS = 15_000

/** Turns new incident updates and windows into e-mails and sends the ones waiting. */
export async function sendStatusMail(deps: {
  db: Db
  secret: string
  panelUrl: string
  log: Logger
  fetch?: typeof fetch
}) {
  await expandStatusNotifications(deps.db)
  const deliveries = await takeStatusDeliveries(deps.db, BATCH)
  if (deliveries.length === 0) return 0
  const channelIds = [...new Set(deliveries.map((d) => d.page.emailChannelId))]
  const channels = new Map(
    (
      await deps.db
        .selectFrom('channel')
        .selectAll()
        .where('id', 'in', channelIds)
        .where('enabled', '=', true)
        .execute()
    ).map((c) => [c.id, c as ChannelRow]),
  )
  let sent = 0
  for (const delivery of deliveries) {
    const channel = channels.get(delivery.page.emailChannelId)
    let error: string | null = null
    try {
      if (!channel || !isEmailIntegration(channel.integration))
        throw new Error('The page has no enabled email channel')
      await sendDirectEmail(
        channel.integration,
        channelConfig(channel, deps.secret),
        { to: delivery.email, ...statusMail(delivery, deps.panelUrl) },
        { fetch: deps.fetch ?? fetch, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) },
      )
      sent++
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      deps.log.warn({ page: delivery.page.id, error }, 'status page e-mail not delivered')
    }
    await recordStatusDelivery(deps.db, delivery, error)
  }
  return sent
}
