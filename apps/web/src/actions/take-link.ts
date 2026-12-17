'use server'

import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { actOnEmergencies } from '@/server/chat-actions'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { accessOf } from '@/server/session'
import { checkTakeLink } from '@/server/take-link'

/**
 * "I'm on it" from an e-mail, after the person pressed the button on the
 * page the link opened: the panel's own take, as the person the e-mail went
 * to, on the emergencies it named that are still open and in products they
 * see. Their escalation stops.
 */
export async function takeByLinkAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('takeLink')
  const now = new Date()
  const checked = await checkTakeLink(String(formData.get('token') ?? ''), now)
  if ('problem' in checked) return { error: t(`problems.${checked.problem}`) }
  const { claim, member } = checked
  const { reached, outside } = await actOnEmergencies(services().db, {
    orgId: claim.org,
    userId: claim.user,
    userName: member.name,
    action: 'take',
    incidentIds: claim.incidents,
    via: t('via'),
    closeNote: '',
    access: await accessOf(claim.org, claim.user, member.role),
    at: now,
  })
  if (reached > 0) await tellLive(claim.org, 'incidents')
  revalidatePath('/take')
  return {
    notice: {
      ok: reached > 0,
      text:
        reached === 0 && outside > 0
          ? t('notYours')
          : reached === 0
            ? t('over')
            : t('took', { count: reached }),
    },
  }
}
