'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { connectPlay, type PlayError, updatePlay } from '@/server/play'
import { requireManager } from '@/server/session'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

/** The JSON key file chosen, or the JSON pasted as text. */
async function keyOf(formData: FormData): Promise<string> {
  const file = formData.get('keyFile')
  if (file && typeof file !== 'string' && file.size > 0 && file.size < 20_000)
    return (await file.text()).trim()
  return text(formData.get('serviceAccount'))
}

async function errorText(error: PlayError, message?: string) {
  const t = await getTranslations('play.errors')
  if (message && error === 'key') return t('keyWith', { message })
  return t(error)
}

/** "Connect" in the Connect Google Play dialog. */
export async function connectPlayAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const result = await connectPlay(org.id, {
    serviceAccount: await keyOf(formData),
    bucket: text(formData.get('bucket')),
    packages: text(formData.get('packages')),
    name: text(formData.get('name')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('connect_store', { id: result.id, name: text(formData.get('name')) || 'Google Play' })
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Change" on the account's page: a new key file, bucket or package names. */
export async function updatePlayAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await updatePlay(org.id, id, {
    serviceAccount: await keyOf(formData),
    bucket: text(formData.get('bucket')),
    packages: text(formData.get('packages')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('update_store_key', { id }, { bucket: text(formData.get('bucket')) })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}
