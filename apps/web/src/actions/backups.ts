'use server'

import {
  backupPrefix,
  getOrganizationSettings,
  isBackupTime,
  readBackupTarget,
  setBackupSchedule,
  setBackupTarget,
} from '@octadash/db'
import { s3ExportConfig } from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { testBackupTarget } from '@/server/backups'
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

const PAGE = '/settings/storage'

/**
 * Where backups go, chosen in the panel: an S3-compatible bucket (R2, S3, B2)
 * that comes before the server's OCTADASH_BACKUP_* settings. Intent "test"
 * tries the form as it is before saving, "remove" goes back to the server's
 * settings. The secret key is kept encrypted and never shown again: left
 * blank, the saved one stays. Owners only, like the schedule.
 */
export async function saveBackupTargetAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('storage.backups.target')
  const { org } = await requireOrg()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const { db, env } = services()
  const intent = String(formData.get('intent') ?? 'save')
  if (intent === 'remove') {
    await setBackupTarget(db, null, env.OCTADASH_SECRET)
    await audit('set_backup_target', {}, { panel: false })
    revalidatePath(PAGE)
    return { done: true }
  }

  const field = (name: string) => String(formData.get(name) ?? '').trim()
  const typedSecret = String(formData.get('secretAccessKey') ?? '')
  const saved = typedSecret
    ? null
    : await readBackupTarget(db, env.OCTADASH_SECRET).catch(() => null)
  const parsed = s3ExportConfig.safeParse({
    endpoint: field('endpoint').replace(/\/+$/, ''),
    bucket: field('bucket'),
    region: field('region') || 'auto',
    prefix: field('prefix'),
    accessKeyId: field('accessKeyId'),
    secretAccessKey: typedSecret || saved?.secretAccessKey || '',
  })
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))]
    return {
      error: t('errors.fields', {
        fields: fields.map((key) => t(`fields.${key}` as 'fields.endpoint')).join(', '),
      }),
    }
  }
  const prefix = backupPrefix(parsed.data.prefix)
  if (!prefix) return { error: t('errors.prefix') }
  const config = { ...parsed.data, prefix }

  const failed = await testBackupTarget(config)
  if (intent === 'test') {
    return {
      notice: failed
        ? { ok: false, text: t('testFailed', { error: failed }) }
        : { ok: true, text: t('testOk') },
    }
  }
  // A destination that does not answer is not saved: the next backup would fail.
  if (failed) return { error: t('testFailed', { error: failed }) }
  await setBackupTarget(
    db,
    { ...config, secretAccessKey: typedSecret || undefined },
    env.OCTADASH_SECRET,
  )
  await audit(
    'set_backup_target',
    {},
    { panel: true, host: new URL(config.endpoint).host, bucket: config.bucket, prefix },
  )
  revalidatePath(PAGE)
  return { done: true }
}
