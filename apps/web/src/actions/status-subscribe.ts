'use server'

import {
  confirmStatusSubscription,
  findPublicStatusPage,
  statusSubscription,
  subscribeStatus,
  unsubscribeStatus,
} from '@octadash/db'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { services } from '@/server/context'
import { allowSubscribe, emailConfirmation } from '@/server/status-subscribe'

/**
 * The public side of subscriptions: anyone can ask, only the address's owner
 * can confirm (from the e-mail), and the answer is the same whether the
 * address was new, waiting or already in, so the form tells nobody who is
 * subscribed.
 */
export async function subscribeStatusAction(_: FormState, formData: FormData): Promise<FormState> {
  const slug = String(formData.get('page') ?? '')
  const { db } = services()
  const found = await findPublicStatusPage(db, { slug })
  const channelId = found?.page.email_channel_id
  if (!found || !channelId) return { error: 'Not available.' }
  const { page, components } = found
  const t = await getTranslations({ locale: page.locale, namespace: 'statusPage.subscribe' })
  // A field people never see: bots fill it.
  if (String(formData.get('website') ?? ''))
    return { done: true, notice: { ok: true, text: t('sent') } }
  const email = String(formData.get('email') ?? '').trim()
  if (!z.email().max(254).safeParse(email).success) return { error: t('errors.email') }
  const every = formData.get('every') !== 'some'
  const picked = formData
    .getAll('system')
    .map((v) => Number(v))
    .flatMap((i) => {
      const component = Number.isInteger(i) ? components[i] : undefined
      return component ? [component.monitor_id] : []
    })
  if (!every && picked.length === 0) return { error: t('errors.systems') }
  const h = await headers()
  const ip = (h.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || h.get('x-real-ip') || ''
  if (!allowSubscribe({ ip, pageId: page.id })) return { error: t('errors.tooMany') }
  const result = await subscribeStatus(db, page.id, email, every ? null : picked)
  if (result.state === 'pending') {
    const sent = await emailConfirmation({
      channelId,
      orgId: page.org_id,
      pageTitle: page.title,
      locale: page.locale,
      email,
      token: result.token,
    }).catch(() => false)
    if (!sent) return { error: t('errors.send') }
  }
  return { done: true, notice: { ok: true, text: t('sent') } }
}

export async function confirmSubscriptionAction(formData: FormData) {
  const token = String(formData.get('token') ?? '')
  const { db } = services()
  const found = await statusSubscription(db, token)
  if (!found) redirect(`/status-subscription/${encodeURIComponent(token)}`)
  await confirmStatusSubscription(db, token)
  redirect(`/status-subscription/${encodeURIComponent(token)}?done=confirmed`)
}

export async function leaveSubscriptionAction(formData: FormData) {
  const token = String(formData.get('token') ?? '')
  const { db } = services()
  const found = await statusSubscription(db, token)
  await unsubscribeStatus(db, token)
  const back = found ? `&page=${encodeURIComponent(found.slug)}&locale=${found.locale}` : ''
  redirect(`/status-subscription/${encodeURIComponent(token)}?done=left${back}`)
}
