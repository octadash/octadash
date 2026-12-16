import { type Logger, uuidv7 } from '@octadash/core'
import {
  coversProduct,
  type Db,
  findEmailChannel,
  type IncidentKind,
  NOTICE_KINDS,
  type PendingIncident,
  type PersonTarget,
  type PersonTopic,
  recordNotification,
} from '@octadash/db'
import { type AlertMessage, type ChannelSettings, reachPeople } from '@octadash/integrations'
import { type AlertEvent, type AlertLocale, alertLocale } from './alert-text'
import { channelConfig, SEND_TIMEOUT_MS } from './alerts'

/** The personal topic an incident falls under. */
export function personTopicOf(incident: Pick<PendingIncident, 'kind' | 'level'>): PersonTopic {
  if (NOTICE_KINDS.includes(incident.kind as IncidentKind)) return 'notice'
  return incident.level === 'signal' ? 'signal' : 'emergency'
}

export interface PersonalDelivery {
  target: PersonTarget
  event: AlertEvent
  incidents: PendingIncident[]
}

/**
 * Who hears about what, on top of the team's channels: each person who chose
 * the incident's topic, in its organization, for its product. Incidents for
 * the same person, event and topic become one message, like a team delivery.
 */
export function planPersonal(
  incidents: PendingIncident[],
  targets: Partial<Record<PersonTopic, PersonTarget[]>>,
): PersonalDelivery[] {
  const byKey = new Map<string, PersonalDelivery>()
  for (const incident of incidents) {
    const event: AlertEvent = incident.resolved_at ? 'resolve' : 'open'
    const topic = personTopicOf(incident)
    for (const target of targets[topic] ?? []) {
      if (target.orgId !== incident.org_id || !coversProduct(target, incident.project_id)) continue
      const key = `${target.orgId}:${target.userId}:${event}:${topic}`
      const delivery = byKey.get(key) ?? { target, event, incidents: [] }
      delivery.incidents.push(incident)
      byKey.set(key, delivery)
    }
  }
  return [...byKey.values()]
}

export interface PersonalSendDeps {
  db: Db
  secret: string
  log: Logger
  fetch: typeof fetch
}

/**
 * Sends one message to one person (their e-mail and their channels) and
 * records each attempt, with who it was for. The e-mail goes through the
 * organization's first e-mail channel; `mailers` caches it per run.
 */
export async function sendToPerson(
  deps: PersonalSendDeps,
  target: PersonTarget,
  build: (locale: AlertLocale) => AlertMessage,
  record: {
    event: 'open' | 'resolve' | 'summary' | 'mention' | 'page'
    incidentIds: string[]
    /** An emergency that opened: chat messages carry "I'm on it" and "Resolved". */
    actionable?: boolean
  },
  mailers = new Map<string, Promise<(ChannelSettings & { locale: string }) | null>>(),
) {
  let mailer = mailers.get(target.orgId)
  if (!mailer) {
    mailer = findEmailChannel(deps.db, target.orgId).then((row) =>
      row
        ? {
            id: row.id,
            integration: row.integration,
            config: channelConfig(row, deps.secret),
            locale: row.locale,
          }
        : null,
    )
    mailers.set(target.orgId, mailer)
  }
  const emailChannel = target.email ? await mailer : null
  const locale = alertLocale(target.channels[0]?.locale ?? emailChannel?.locale ?? 'en')
  const message = build(locale)
  const deliveries = await reachPeople(
    [
      {
        userId: target.userId,
        email: target.email,
        channels: target.channels.map((channel) => ({
          id: channel.id,
          integration: channel.integration,
          config: channelConfig(channel, deps.secret),
        })),
      },
    ],
    message,
    {
      emailChannel,
      fetch: deps.fetch,
      timeoutMs: SEND_TIMEOUT_MS,
      ...(record.actionable ? { newId: () => uuidv7() } : {}),
    },
  )
  for (const delivery of deliveries) {
    if (!delivery.ok) {
      deps.log.warn(
        { user: delivery.userId, channel: delivery.channelId, error: delivery.error },
        'personal message not delivered',
      )
    }
    await recordNotification(deps.db, {
      ...(delivery.id ? { id: delivery.id } : {}),
      ...(delivery.sent && delivery.id
        ? {
            chat: {
              ref: delivery.sent,
              message: {
                ...message,
                buttons: message.buttons && { ...message.buttons, ref: delivery.id },
              },
            },
          }
        : {}),
      orgId: target.orgId,
      channelId: delivery.channelId,
      userId: delivery.userId,
      incidentIds: record.incidentIds,
      event: record.event,
      ok: delivery.ok,
      error: delivery.error,
    })
  }
}
