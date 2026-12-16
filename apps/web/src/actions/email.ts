'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import {
  connectEmail,
  type EmailError,
  removeEmail,
  setEmailSecret,
  setSender,
} from '@/server/email'
import { requireManager } from '@/server/session'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function errorText(error: EmailError) {
  const t = await getTranslations('emailSettings.errors')
  return t(error)
}

/** "Connect" in the Connect an e-mail provider dialog: makes the webhook address. */
export async function connectEmailAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const provider = text(formData.get('provider'))
  const name = text(formData.get('name'))
  const result = await connectEmail(org.id, { provider, name })
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('connect_email', { id: result.id, name: name || null }, { provider })
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Paste the signing secret" (Resend) on a connection's page. */
export async function setEmailSecretAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await setEmailSecret(org.id, id, text(formData.get('secret')))
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('update_email_secret', { id })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** The product of a sender, saved as soon as it is picked. */
export async function setEmailProductAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const sender = text(formData.get('sender'))
  const product = text(formData.get('product'))
  const result = await setSender(org.id, id, sender, { product: product || null })
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_email_sender', { id }, { sender, product: product || null })
  revalidatePath(`/settings/integrations/${id}`)
  revalidatePath('/', 'layout')
  return { done: true }
}

/** The DKIM selector of a sender's domain; empty goes back to the one Octadash finds. */
export async function setEmailSelectorAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const sender = text(formData.get('sender'))
  const selector = text(formData.get('selector'))
  const result = await setSender(org.id, id, sender, { selector: selector || null })
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_email_sender', { id }, { sender, selector: selector || null })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** "Remove connection". Events already received stay. */
export async function removeEmailAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await removeEmail(org.id, id)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('remove_email_connection', { id })
  revalidatePath('/settings/integrations')
  redirect('/settings/integrations')
}
