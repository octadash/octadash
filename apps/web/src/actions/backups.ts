'use server'

import { getOrganizationSettings, isBackupTime, setBackupSchedule } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireOrg } from '@/server/session'

/**
 * Turns the worker's daily backup on (at a time, in the organization's time
 * zone, checked after when asked) or off with intent "off". Owners only, like
 * the rest of Settings › File storage: the schedule is the whole install's.
 */
export async function saveBackupScheduleAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('storage.backups.schedule')
  const { org } = await requireOrg()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const { db } = services()
  if (formData.get('intent') === 'off') {
    await setBackupSchedule(db, null)
    await audit('set_backup_schedule', {}, { on: false })
  } else {
    const time = String(formData.get('time') ?? '')
    if (!isBackupTime(time)) return { error: t('badTime') }
    const { timeZone } = await getOrganizationSettings(db, org.id)
    const verify = formData.get('verify') === 'on'
    await setBackupSchedule(db, { time, timeZone, verify })
    await audit('set_backup_schedule', {}, { on: true, time, timeZone, verify })
  }
  revalidatePath('/settings/storage')
  return { done: true }
}
