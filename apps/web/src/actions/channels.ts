'use server'

import { decryptSecret, encryptSecret, uuidv7 } from '@octadash/core'
import {
  createChannel,
  type Db,
  deleteChannel,
  getChannel,
  getChannelFor,
  updateChannel,
} from '@octadash/db'
import {
  builtinIntegrations,
  deleteTelegramWebhook,
  findTelegramChats,
  formFields,
  type NotificationIntegration,
  setTelegramWebhook,
  splitSecrets,
  type TelegramChat,
} from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { buttonsAddress, telegramSecret } from '@/server/chat-actions'
import { services } from '@/server/context'
import { requireManager, requireTwoStepDone } from '@/server/session'

const LOCALES = ['en', 'pt-BR']

function notifier(id: string) {
  return builtinIntegrations.find(
    (i): i is NotificationIntegration => i.kind === 'notification' && i.id === id,
  )
}

/** Reads the integration's fields from the form. Blank secrets keep the saved ones. */
function readFields(
  integration: NotificationIntegration,
  formData: FormData,
  saved: Record<string, string>,
) {
  const values: Record<string, unknown> = {}
  for (const field of formFields(integration)) {
    const raw = formData.get(`field.${field.key}`)
    if (field.type === 'boolean') {
      values[field.key] = raw === 'on'
      continue
    }
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (text === '') {
      if (field.secret && saved[field.key]) values[field.key] = saved[field.key]
      continue
    }
    values[field.key] = field.type === 'number' ? Number(text) : text
  }
  // SMTP: port 465 is TLS from the first byte; 587 and the rest upgrade with STARTTLS.
  if (integration.id === 'smtp') values.secure = Number(values.port ?? 587) === 465
  return values
}

/** Own channels reach one person; e-mail reaches them through their account's address instead. */
const PERSONAL_EXCLUDED = ['smtp', 'resend']

/**
 * Who is changing channels: a manager for the team's channels, anyone for
 * their own (the form says `personal`). `userId` is set for one's own.
 */
async function channelScope(personal: boolean) {
  if (personal) {
    const { org, user } = await requireTwoStepDone()
    return { org, userId: user.id as string }
  }
  const { org } = await requireManager()
  return { org, userId: null }
}

/** A team channel, or one of this person's own, never someone else's. */
async function findChannel(db: Db, orgId: string, userId: string | null, id: string) {
  if (!id) return undefined
  if (!userId) return getChannel(db, orgId, id)
  const channel = await getChannelFor(db, orgId, userId, id)
  return channel?.user_id === userId ? channel : undefined
}

function revalidateChannels() {
  revalidatePath('/settings/channels')
  revalidatePath('/settings/notifications')
}

function recipients(config: Record<string, unknown>) {
  return String(config.to ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean).length
}

export async function saveChannelAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('channels.errors')
  const { org, userId } = await channelScope(formData.get('personal') === '1')
  const { db, env } = services()
  const channelId = String(formData.get('channelId') ?? '')
  const current = channelId ? await findChannel(db, org.id, userId, channelId) : undefined
  if (channelId && !current) return { error: t('notFound') }

  const integration = notifier(current?.integration ?? String(formData.get('integration') ?? ''))
  if (!integration) return { error: t('pickType') }
  if (userId && PERSONAL_EXCLUDED.includes(integration.id)) return { error: t('pickType') }
  const name = String(formData.get('name') ?? '').trim()
  if (!name || name.length > 80) return { error: t('name') }
  const locale = String(formData.get('locale') ?? '')
  if (!LOCALES.includes(locale)) return { error: t('checkFields') }

  const saved: Record<string, string> = {}
  for (const [key, value] of Object.entries((current?.secrets as Record<string, string>) ?? {})) {
    saved[key] = decryptSecret(value, env.OCTADASH_SECRET)
  }
  const parsed = integration.config.safeParse(readFields(integration, formData, saved))
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? '')))]
    const labels = await getTranslations(`channels.fields.${integration.id}`)
    return { error: t('fields', { fields: keys.map((key) => labels(key)).join(', ') }) }
  }

  // "Send test" tries the form as it is, before anything is saved.
  if (formData.get('intent') === 'test') {
    const tChannels = await getTranslations('channels')
    const result = await integration.test(parsed.data, {
      fetch,
      signal: AbortSignal.timeout(15_000),
    })
    if (!result.ok) return { notice: { ok: false, text: result.message ?? t('checkFields') } }
    const count = recipients(parsed.data as Record<string, unknown>)
    return {
      notice: {
        ok: true,
        text:
          integration.id === 'smtp' || integration.id === 'resend'
            ? tChannels('testEmailOk', { count })
            : tChannels('testOk'),
      },
    }
  }

  const id = current?.id ?? uuidv7()
  // Telegram's buttons need the bot pointed at this channel's address, before
  // anything is saved: a bot Telegram refuses leaves the form open to fix.
  if (integration.id === 'telegram') {
    const problem = await pointTelegram(
      parsed.data as { botToken: string; buttons: boolean },
      Boolean((current?.config as { buttons?: boolean } | undefined)?.buttons),
      id,
    )
    if (problem) return { error: problem }
  }

  const { plain, secrets } = splitSecrets(integration, parsed.data as Record<string, unknown>)
  const encrypted = Object.fromEntries(
    Object.entries(secrets).map(([key, value]) => [key, encryptSecret(value, env.OCTADASH_SECRET)]),
  )
  const input = { name, locale, config: plain, secrets: encrypted, enabled: true }
  const detail = { integration: integration.id, locale, ...plain, ...(userId ? { own: true } : {}) }
  if (current) {
    await updateChannel(db, org.id, current.id, input)
    await audit('update_channel', { id: current.id, name }, detail)
  } else {
    const created = await createChannel(db, org.id, {
      ...input,
      id,
      integration: integration.id,
      userId: userId ?? undefined,
    })
    await audit('create_channel', { id: created.id, name }, detail)
  }
  revalidateChannels()
  return { done: true }
}

/**
 * Buttons on: the bot's updates go to this channel's address, with a secret
 * only Octadash and Telegram know. Buttons turned off: the bot gets its
 * updates back. Returns what went wrong, in words, or null.
 */
async function pointTelegram(
  cfg: { botToken: string; buttons: boolean },
  had: boolean,
  id: string,
) {
  const t = await getTranslations('channels.buttons')
  const { env } = services()
  const ctx = { fetch, signal: AbortSignal.timeout(10_000) }
  try {
    if (cfg.buttons) {
      const url = buttonsAddress(env.OCTADASH_URL, 'telegram', id)
      if (!url.startsWith('https://')) return t('httpsOnly', { url: env.OCTADASH_URL })
      await setTelegramWebhook(cfg.botToken, url, telegramSecret(env.OCTADASH_SECRET, id), ctx)
    } else if (had) {
      await deleteTelegramWebhook(cfg.botToken, ctx)
    }
    return null
  } catch (error) {
    return t('telegramFailed', { reason: error instanceof Error ? error.message : 'network' })
  }
}

export async function deleteChannelAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org, userId } = await channelScope(formData.get('personal') === '1')
  const { db } = services()
  const channel = await findChannel(db, org.id, userId, String(formData.get('channelId') ?? ''))
  if (channel) {
    await deleteChannel(db, org.id, channel.id)
    await audit(
      'delete_channel',
      { id: channel.id, name: channel.name },
      userId ? { own: true } : undefined,
    )
  }
  revalidateChannels()
  return { done: true }
}

export type TestState = { ok: boolean; message?: string } | undefined

/** Sends a test message through a saved channel and says what happened. */
export async function testChannelAction(_: TestState, formData: FormData): Promise<TestState> {
  const t = await getTranslations('channels.errors')
  const { org, userId } = await channelScope(formData.get('personal') === '1')
  const { db, env } = services()
  const channel = await findChannel(db, org.id, userId, String(formData.get('channelId') ?? ''))
  const integration = channel && notifier(channel.integration)
  if (!channel || !integration) return { ok: false, message: t('notFound') }
  const config: Record<string, unknown> = { ...(channel.config as Record<string, unknown>) }
  for (const [key, value] of Object.entries(channel.secrets as Record<string, string>)) {
    config[key] = decryptSecret(value, env.OCTADASH_SECRET)
  }
  const parsed = integration.config.safeParse(config)
  if (!parsed.success) return { ok: false, message: t('checkFields') }
  const result = await integration.test(parsed.data, { fetch, signal: AbortSignal.timeout(15_000) })
  await audit('test_channel', { id: channel.id, name: channel.name }, { ok: result.ok })
  return result
}

export type FindChatsState =
  { ok: true; chats: TelegramChat[] } | { ok: false; message: string } | undefined

/**
 * "Find it for me": the chats that wrote to the bot lately. Uses the token in
 * the form, or the saved one when editing and the field was left blank.
 */
export async function findTelegramChatsAction(
  botToken: string,
  channelId?: string,
  personal = false,
): Promise<FindChatsState> {
  const t = await getTranslations('channels.find')
  const { org, userId } = await channelScope(personal)
  const { db, env } = services()
  let token = botToken.trim()
  if (!token && channelId) {
    const channel = await findChannel(db, org.id, userId, channelId)
    const saved = (channel?.secrets as Record<string, string> | undefined)?.botToken
    if (saved) token = decryptSecret(saved, env.OCTADASH_SECRET)
  }
  if (!token) return { ok: false, message: t('noToken') }
  try {
    const found = await findTelegramChats(token, { fetch, signal: AbortSignal.timeout(10_000) })
    if (!found.ok) {
      return {
        ok: false,
        message:
          found.message === 'invalid-token'
            ? t('badToken')
            : /webhook/i.test(found.message)
              ? t('webhookOn')
              : t('failed', { reason: found.message }),
      }
    }
    if (found.chats.length === 0) return { ok: false, message: t('none') }
    return found
  } catch {
    return { ok: false, message: t('failed', { reason: 'network' }) }
  }
}
