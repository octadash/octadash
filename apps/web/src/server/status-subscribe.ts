import { decryptSecret } from '@octadash/core'
import { isEmailIntegration, sendDirectEmail } from '@octadash/integrations'
import { getTranslations } from 'next-intl/server'
import { services } from './context'

/**
 * A few subscriptions per address of the visitor and per page, in this
 * process: the form sends e-mails, so it must not become a way to send many.
 */
const hits = new Map<string, number[]>()
const WINDOW_MS = 60 * 60_000

export function allowSubscribe(keys: { ip: string; pageId: string }, now = Date.now()) {
  const limits: [string, number][] = [
    [`ip:${keys.ip}`, 5],
    [`page:${keys.pageId}`, 60],
  ]
  for (const [key, max] of limits) {
    const recent = (hits.get(key) ?? []).filter((at) => now - at < WINDOW_MS)
    if (recent.length >= max) return false
    hits.set(key, recent)
  }
  for (const [key] of limits) hits.get(key)?.push(now)
  if (hits.size > 10_000) hits.clear()
  return true
}

/** Sends the confirmation link through the page's email channel, in the page's language. */
export async function emailConfirmation(input: {
  channelId: string
  orgId: string
  pageTitle: string
  locale: string
  email: string
  token: string
}) {
  const { db, env } = services()
  const channel = await db
    .selectFrom('channel')
    .selectAll()
    .where('id', '=', input.channelId)
    .where('org_id', '=', input.orgId)
    .where('enabled', '=', true)
    .executeTakeFirst()
  if (!channel || !isEmailIntegration(channel.integration)) return false
  const config: Record<string, unknown> = { ...(channel.config as Record<string, unknown>) }
  for (const [key, value] of Object.entries((channel.secrets as Record<string, string>) ?? {})) {
    config[key] = decryptSecret(value, env.OCTADASH_SECRET)
  }
  const locale = input.locale === 'pt-BR' ? 'pt-BR' : 'en'
  const t = await getTranslations({ locale, namespace: 'statusPage.mail' })
  const link = `${env.OCTADASH_URL.replace(/\/$/, '')}/status-subscription/${input.token}`
  await sendDirectEmail(
    channel.integration,
    config,
    {
      to: input.email,
      subject: t('subject', { title: input.pageTitle }),
      text: t('body', { title: input.pageTitle, link }),
    },
    { fetch, signal: AbortSignal.timeout(15_000) },
  )
  return true
}
