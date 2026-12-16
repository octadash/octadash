'use server'

import {
  checkMaintenance,
  deleteMaintenance,
  endMaintenance,
  getOrganizationSettings,
  type MaintenanceRepeat,
  type MaintenanceTarget,
  saveMaintenance,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { localToInstant } from '@/lib/maintenance'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { requireManager } from '@/server/session'
import { forgetPublicStatus } from '@/server/status-page'

const text = (formData: FormData, name: string) => String(formData.get(name) ?? '').trim()

/**
 * Schedules a window, or changes one (`windowId`). Times come as the
 * organization's wall clock. Targets: `whole` holds product ids, `monitor`
 * holds `<product>:<monitor>`.
 */
export async function saveMaintenanceAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('maintenance.errors')
  const { org, user } = await requireManager()
  const { db } = services()
  const { timeZone } = await getOrganizationSettings(db, org.id)
  const startsAt = localToInstant(text(formData, 'startsAt'), timeZone)
  const endsAt = localToInstant(text(formData, 'endsAt'), timeZone)
  if (!startsAt || !endsAt) return { error: t('times') }
  const targets: MaintenanceTarget[] = [
    ...formData.getAll('whole').map((id) => ({ projectId: String(id), monitorId: null })),
    ...formData.getAll('monitor').flatMap((value) => {
      const [projectId, monitorId] = String(value).split(':')
      return projectId && monitorId ? [{ projectId, monitorId }] : []
    }),
  ]
  const repeatValue = text(formData, 'repeat')
  const repeat: MaintenanceRepeat | null =
    repeatValue === 'daily' || repeatValue === 'weekly' ? repeatValue : null
  const untilValue = text(formData, 'repeatUntil')
  const repeatUntil =
    repeat && /^\d{4}-\d{2}-\d{2}$/.test(untilValue)
      ? localToInstant(`${untilValue}T23:59`, timeZone)
      : null
  const input = {
    title: text(formData, 'title'),
    body: text(formData, 'body') || null,
    startsAt,
    endsAt,
    targets,
    repeat,
    repeatUntil,
    timeZone,
  }
  const wrong = checkMaintenance(input)
  if (wrong) return { error: t(wrong) }
  const id = text(formData, 'windowId') || undefined
  const saved = await saveMaintenance(db, org.id, input, user.id, id)
  if (!saved) return { error: t(id ? 'notFound' : 'targets') }
  await audit(
    'save_maintenance',
    { id: id ?? null, name: input.title },
    {
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      targets: targets.length,
      repeat,
    },
  )
  await tellLive(org.id, 'monitors')
  forgetPublicStatus()
  revalidatePath('/settings/maintenance')
  return { done: true }
}

/** Ends a window that is on now; one that has not started is called off. */
export async function endMaintenanceAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  await endMaintenance(services().db, org.id, text(formData, 'windowId'))
  await audit('end_maintenance', { id: text(formData, 'windowId') })
  await tellLive(org.id, 'monitors')
  forgetPublicStatus()
  revalidatePath('/settings/maintenance')
  return { done: true }
}

export async function deleteMaintenanceAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  await deleteMaintenance(services().db, org.id, text(formData, 'windowId'))
  await audit('delete_maintenance', { id: text(formData, 'windowId') })
  await tellLive(org.id, 'monitors')
  forgetPublicStatus()
  revalidatePath('/settings/maintenance')
  return { done: true }
}
