'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import {
  connectSearchConsole,
  type SearchConsoleError,
  updateSearchConsole,
} from '@/server/search-console'
import { requireManager } from '@/server/session'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

/** The JSON key file chosen, or the JSON pasted as text. */
async function keyOf(formData: FormData): Promise<string> {
  const file = formData.get('keyFile')
  if (file && typeof file !== 'string' && file.size > 0 && file.size < 20_000)
    return (await file.text()).trim()
  return text(formData.get('serviceAccount'))
}

async function errorText(error: SearchConsoleError, message?: string) {
  const t = await getTranslations('searchConsole.errors')
  if (message && error === 'key') return t('keyWith', { message })
  return t(error)
}

/** "Connect" in the Connect Search Console dialog. */
export async function connectSearchConsoleAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const name = text(formData.get('name'))
  const result = await connectSearchConsole(org.id, { serviceAccount: await keyOf(formData), name })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('connect_store', { id: result.id, name: name || 'Google Search Console' })
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Change key" on the account's page. */
export async function updateSearchConsoleAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await updateSearchConsole(org.id, id, { serviceAccount: await keyOf(formData) })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('update_store_key', { id })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}
