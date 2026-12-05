'use server'

import { getSource, MAX_RATE_LIMIT, setItemQuota, setSourceRateLimit } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { services } from '@/server/context'
import { isOwner, requireManager, requireOrg } from '@/server/session'

/** Empty: none. Otherwise a whole number, spaces and separators ignored. */
function wholeNumber(value: FormDataEntryValue | null): number | null | 'bad' {
  const text = String(value ?? '').replace(/[\s.,_]/g, '')
  if (!text) return null
  return /^\d+$/.test(text) ? Number(text) : 'bad'
}

/** Owners: the items a month the organization takes; empty for no quota. */
export async function setItemQuotaAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireOrg()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const quota = wholeNumber(formData.get('quota'))
  if (quota === 'bad' || quota === 0 || (quota !== null && !Number.isSafeInteger(quota))) {
    return { error: t('quota') }
  }
  await setItemQuota(services().db, org.id, quota)
  revalidatePath('/settings/usage')
  return { done: true }
}

/** Owners and admins: one source's rate; empty goes back to the install's default. */
export async function setSourceRateLimitAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireManager()
  const { db } = services()
  const source = await getSource(db, org.id, String(formData.get('source') ?? ''))
  if (!source) return { error: t('source') }
  const limit = wholeNumber(formData.get('limit'))
  if (limit === 'bad' || (limit !== null && limit > MAX_RATE_LIMIT)) return { error: t('rate') }
  await setSourceRateLimit(db, org.id, source.id, limit)
  revalidatePath('/settings/usage')
  return { done: true }
}
