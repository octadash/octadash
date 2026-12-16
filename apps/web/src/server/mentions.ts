import { decryptSecret } from '@octadash/core'
import {
  type ChannelRow,
  findEmailChannel,
  type Mentioned,
  personTargets,
  recordNotification,
} from '@octadash/db'
import { reachPeople } from '@octadash/integrations'
import { after } from 'next/server'
import { getTranslations } from 'next-intl/server'
import { warn } from './audit'
import { services } from './context'

const SEND_TIMEOUT_MS = 15_000

function settingsOf(channel: ChannelRow, secret: string) {
  const config: Record<string, unknown> = { ...((channel.config as Record<string, unknown>) ?? {}) }
  for (const [key, value] of Object.entries((channel.secrets as Record<string, string>) ?? {})) {
    config[key] = decryptSecret(value, secret)
  }
  return { id: channel.id, integration: channel.integration, config }
}

/**
 * Tells the members a comment mentions, after the answer went back (a slow
 * mail server never holds the page): each one as they chose in Notifications,
 * by e-mail when they chose nothing. Each attempt is recorded, like an alert.
 */
export function tellMentioned(input: {
  orgId: string
  author: string
  mentioned: Mentioned[]
  /** What the comment is on: "Shop: TypeError…" or "Shop API is down". */
  where: string
  body: string
  /** The page of the issue or emergency, from the panel's root. */
  path: string
  project?: { id: string; name: string }
  incidentId?: string
}) {
  if (input.mentioned.length === 0) return
  after(async () => {
    try {
      const { db, env } = services()
      const people = await personTargets(
        db,
        [input.orgId],
        'mention',
        input.mentioned.map((m) => m.id),
      )
      if (people.length === 0) return
      const mailer = people.some((p) => p.email) ? await findEmailChannel(db, input.orgId) : null
      const emailChannel = mailer ? settingsOf(mailer, env.OCTADASH_SECRET) : null
      const locale = mailer?.locale === 'pt-BR' ? 'pt-BR' : 'en'
      const t = await getTranslations({ locale, namespace: 'comments.mail' })
      const message = {
        severity: 'info' as const,
        title: t('title', { author: input.author, where: input.where }),
        body: t('body', { author: input.author, body: input.body }),
        url: `${env.OCTADASH_URL.replace(/\/$/, '')}${input.path}`,
        project: input.project,
        occurredAt: new Date(),
      }
      const deliveries = await reachPeople(
        people.map((p) => ({
          userId: p.userId,
          email: p.email,
          channels: p.channels.map((c) => settingsOf(c, env.OCTADASH_SECRET)),
        })),
        message,
        { emailChannel, fetch, timeoutMs: SEND_TIMEOUT_MS },
      )
      for (const d of deliveries) {
        await recordNotification(db, {
          orgId: input.orgId,
          channelId: d.channelId,
          userId: d.userId,
          incidentIds: input.incidentId ? [input.incidentId] : [],
          event: 'mention',
          ok: d.ok,
          error: d.error,
        })
      }
    } catch (err) {
      warn('mention', err)
    }
  })
}
