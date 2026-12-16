'use server'

import { createUptimeLocation, deleteUptimeLocation, listUptimeLocations } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireTwoStepDone } from '@/server/session'

/** Probes check every monitor of the install, so only an owner adds or removes one. */
async function requireOwner() {
  const context = await requireTwoStepDone()
  if (!isOwner(context.org.role)) throw new Error('Only an owner manages check locations.')
  return context
}

/** A new place and its token, shown once; only the hash is kept. */
export async function createUptimeLocationAction(
  name: string,
): Promise<{ token: string } | { error: string }> {
  const { user } = await requireOwner()
  const t = await getTranslations('uptimeLocations.errors')
  const clean = name.trim()
  if (clean.length < 1 || clean.length > 60) return { error: t('name') }
  const { token } = await createUptimeLocation(services().db, clean, user.id)
  await audit('create_uptime_location', { name: clean })
  revalidatePath('/settings/locations')
  return { token }
}

/** The place stops counting at once; its probe is refused within a minute. */
export async function deleteUptimeLocationAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  await requireOwner()
  const id = String(formData.get('id') ?? '')
  const place = (await listUptimeLocations(services().db)).find((l) => l.id === id)
  await deleteUptimeLocation(services().db, id)
  if (place) await audit('delete_uptime_location', { id, name: place.name })
  revalidatePath('/settings/locations')
  return { done: true }
}
