import { decryptSecret } from '@octadash/core'
import {
  chatMember,
  chatStateOf,
  getChannelById,
  notificationIncidents,
  setChatState,
} from '@octadash/db'
import {
  builtinIntegrations,
  type ChatButtonLabels,
  type ChatOutcome,
  chatButtons,
  type NotificationIntegration,
} from '@octadash/integrations'
import { getTranslations } from 'next-intl/server'
import {
  actOnEmergencies,
  CHAT_NAMES,
  canActOnEmergencies,
  LINK_TTL_MS,
  signLink,
  telegramSecret,
} from '@/server/chat-actions'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { accessOf } from '@/server/session'
import { mustTurnOnTwoStep } from '@/server/two-step'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A press is a few kilobytes; anything far bigger is not from a chat. */
const MAX_BODY = 256 * 1024

/** Chats wait about three seconds for the answer; the calls back must fit in it. */
const REPLY_TIMEOUT_MS = 2500

const notFound = () => new Response(null, { status: 404 })

/**
 * Where Slack, Discord and Telegram call when someone presses "I'm on it" or
 * "Resolved" under an emergency. One address per channel: its signature (or
 * Telegram's secret) proves the call, its organization is the channel's. The
 * person must be linked to a member, once, through a link only they see; the
 * press is then the panel's own action, by that member.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ integration: string; channelId: string }> },
) {
  const { integration, channelId } = await params
  const buttons = chatButtons[integration]
  if (!buttons || !UUID.test(channelId)) return notFound()
  const { db, env } = services()
  const channel = await getChannelById(db, channelId)
  if (!channel || channel.integration !== integration || !channel.enabled) return notFound()
  const notifier = builtinIntegrations.find(
    (i): i is NotificationIntegration => i.kind === 'notification' && i.id === integration,
  )
  if (!notifier) return notFound()
  const config: Record<string, unknown> = { ...((channel.config as object) ?? {}) }
  for (const [key, value] of Object.entries((channel.secrets as Record<string, string>) ?? {})) {
    config[key] = decryptSecret(value, env.OCTADASH_SECRET)
  }
  const parsed = notifier.config.safeParse(config)
  if (!parsed.success || !buttons.enabled(parsed.data as never)) return notFound()

  const body = await request.text()
  if (body.length > MAX_BODY) return new Response(null, { status: 413 })
  const now = new Date()
  const read = buttons.read(
    { headers: request.headers, body, secret: telegramSecret(env.OCTADASH_SECRET, channel.id) },
    parsed.data as never,
    now,
  )
  if (read.type === 'invalid') return new Response(null, { status: 401 })
  if (read.type === 'answer') return read.response

  const locale = channel.locale === 'pt-BR' ? 'pt-BR' : 'en'
  const t = await getTranslations({ locale, namespace: 'chatButtons' })
  const chat = CHAT_NAMES[integration] ?? notifier.name
  const labels: ChatButtonLabels = { take: t('take'), resolve: t('resolve'), open: t('open') }
  const linkTo = (claim: { action?: 'take' | 'resolve'; ref?: string; org: string }) => ({
    url: `${env.OCTADASH_URL.replace(/\/+$/, '')}/chat-link?t=${signLink(env.OCTADASH_SECRET, {
      ...claim,
      channel: channel.id,
      integration,
      person: read.person.id,
      name: read.person.name,
      until: now.getTime() + LINK_TTL_MS,
    })}`,
    label: t('linkLabel'),
  })

  let outcome: ChatOutcome
  if (read.type === 'start') {
    outcome = {
      type: 'private',
      text: t('linkPrivate', { chat }),
      link: linkTo({ org: channel.org_id }),
    }
  } else {
    const found = await notificationIncidents(db, channel.id, read.ref)
    const member = found && (await chatMember(db, found.orgId, integration, read.person.id))
    if (!found) {
      outcome = { type: 'private', text: t('unknown') }
    } else if (!member) {
      outcome = {
        type: 'private',
        text: t('linkFirst', { chat }),
        link: linkTo({ org: found.orgId, action: read.action, ref: read.ref }),
      }
    } else if (!canActOnEmergencies(member.role)) {
      outcome = { type: 'private', text: t('notAllowed') }
    } else if (await mustTurnOnTwoStep(found.orgId, member.user_id)) {
      // Like their tokens, their chat stops acting until they turn it on.
      outcome = { type: 'private', text: t('twoStep') }
    } else {
      const { reached, outside } = await actOnEmergencies(db, {
        orgId: found.orgId,
        userId: member.user_id,
        userName: member.name,
        action: read.action,
        incidentIds: found.incidentIds,
        via: chat,
        closeNote: t('closeNote', { chat }),
        access: await accessOf(found.orgId, member.user_id, member.role),
        at: now,
      })
      if (reached > 0) {
        // This message changes in the reply below; the others follow in the worker.
        await setChatState(db, read.ref, await chatStateOf(db, found.incidentIds))
        await tellLive(found.orgId, 'incidents')
      }
      outcome =
        reached === 0 && outside > 0
          ? { type: 'private', text: t('notYours') }
          : reached === 0
            ? { type: 'done', line: t('alreadyOver'), left: [], labels }
            : read.action === 'take'
              ? { type: 'done', line: t('took', { name: member.name }), left: ['resolve'], labels }
              : { type: 'done', line: t('resolved', { name: member.name }), left: [], labels }
    }
  }
  return buttons.reply(read, outcome, parsed.data as never, {
    fetch,
    signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
  })
}
