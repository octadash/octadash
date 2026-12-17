'use server'

import { PERSON_TOPICS, type PersonSettings, savePersonSettings } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireTwoStepDone } from '@/server/session'

/** Saves what reaches the signed-in person and where: their e-mail or their own channels. */
export async function savePersonNotificationsAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org, user } = await requireTwoStepDone()
  const routes = Object.fromEntries(
    PERSON_TOPICS.map((topic) => [
      topic,
      formData.getAll(`route.${topic}`).filter((v): v is string => typeof v === 'string'),
    ]),
  ) as PersonSettings['routes']
  const projectIds =
    formData.get('scope') === 'some'
      ? formData.getAll('product').filter((v): v is string => typeof v === 'string')
      : null
  await savePersonSettings(services().db, org.id, user.id, { projectIds, routes })
  await audit('set_my_notifications', { id: user.id, name: user.name }, { routes, projectIds })
  revalidatePath('/settings/notifications')
  return { done: true }
}
