'use server'

import {
  deleteChatLink,
  listChatLinks,
  notificationIncidents,
  recordAudit,
  saveChatLink,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { actOnEmergencies, CHAT_NAMES, canActOnEmergencies, readLink } from '@/server/chat-actions'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { accessOf, getViewer, listMemberships, requireOrg } from '@/server/session'
import { mustTurnOnTwoStep } from '@/server/two-step'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * "Link my account": ties the chat person in the link to the signed-in
 * member, then does the press that brought them here, if any.
 */
export async function linkChatAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('chatLink')
  const { db, env } = services()
  const now = new Date()
  const claim = readLink(env.OCTADASH_SECRET, String(formData.get('token') ?? ''), now)
  if (!claim) return { error: t('expired') }
  const viewer = await getViewer()
  if (!viewer) return { error: t('signIn') }
  const membership = (await listMemberships(viewer.user.id)).find((o) => o.id === claim.org)
  if (!membership) return { error: t('notMember') }
  // An organization that requires two-step sign-in takes no chat link from
  // someone who has not turned it on: the chat would act for them.
  if (await mustTurnOnTwoStep(claim.org, viewer.user.id)) return { error: t('twoStep') }
  await saveChatLink(db, {
    orgId: claim.org,
    integration: claim.integration,
    externalId: claim.person,
    name: claim.name,
    userId: viewer.user.id,
  })
  const chat = CHAT_NAMES[claim.integration] ?? claim.integration
  await recordAudit(db, {
    orgId: claim.org,
    actorId: viewer.user.id,
    actorName: viewer.user.name?.trim() || viewer.user.email,
    via: 'panel',
    action: 'link_chat',
    targetName: `${chat}: ${claim.name}`,
  }).catch(() => {})
  if (!claim.action || !claim.ref) return { notice: { ok: true, text: t('linked', { chat }) } }
  if (!canActOnEmergencies(membership.role)) {
    return { notice: { ok: true, text: t('linkedReadOnly', { chat }) } }
  }
  const found = await notificationIncidents(db, claim.channel, claim.ref)
  const tButtons = await getTranslations('chatButtons')
  const { reached, outside } =
    found && found.orgId === claim.org
      ? await actOnEmergencies(db, {
          orgId: claim.org,
          userId: viewer.user.id,
          userName: viewer.user.name?.trim() || viewer.user.email,
          action: claim.action,
          incidentIds: found.incidentIds,
          via: chat,
          closeNote: tButtons('closeNote', { chat }),
          access: await accessOf(claim.org, viewer.user.id, membership.role),
          at: now,
        })
      : { reached: 0, outside: 0 }
  if (reached > 0) await tellLive(claim.org, 'incidents')
  return {
    notice: {
      ok: true,
      text:
        reached === 0 && outside > 0
          ? t('linkedNotYours', { chat })
          : reached === 0
            ? t('linkedOver', { chat })
            : claim.action === 'take'
              ? t('linkedTook', { chat, count: reached })
              : t('linkedClosed', { chat, count: reached }),
    },
  }
}

/** Removes one of your chat links: presses there then ask to link again. */
export async function unlinkChatAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org, user } = await requireOrg()
  const id = String(formData.get('id') ?? '')
  if (!UUID.test(id)) return { done: true }
  const { db } = services()
  const link = (await listChatLinks(db, org.id, user.id)).find((l) => l.id === id)
  if (!link) return { done: true }
  await deleteChatLink(db, org.id, user.id, id)
  await audit('unlink_chat', {
    id,
    name: `${CHAT_NAMES[link.integration] ?? link.integration}: ${link.external_name}`,
  })
  revalidatePath('/settings/profile')
  return { done: true }
}
