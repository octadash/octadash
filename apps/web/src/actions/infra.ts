'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import {
  connectInfra,
  type InfraError,
  removeInfra,
  setResourcesProduct,
  updateInfraKey,
} from '@/server/infra'
import { requireManager } from '@/server/session'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function errorText(error: InfraError, message?: string) {
  const t = await getTranslations('infra.errors')
  return message && error === 'key' ? t('keyWith', { message }) : t(error)
}

/** "Connect" in the Connect Coolify dialog. */
export async function connectInfraAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const result = await connectInfra(org.id, {
    platform: text(formData.get('platform')) || 'coolify',
    url: text(formData.get('url')),
    key: text(formData.get('key')),
    name: text(formData.get('name')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('connect_infra', { id: result.id, name: text(formData.get('name')) || 'Coolify' })
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Change token" on a connection's page. */
export async function updateInfraKeyAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await updateInfraKey(org.id, id, {
    url: text(formData.get('url')),
    key: text(formData.get('key')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('update_infra_key', { id })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** The product of one resource, or of every resource of a group at once. */
export async function setInfraProductAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const resources = formData
    .getAll('resource')
    .map((v) => (typeof v === 'string' ? v : ''))
    .filter(Boolean)
  const product = text(formData.get('product'))
  const result = await setResourcesProduct(org.id, id, resources, product || null)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_container_product', { id }, { items: resources, product: product || null })
  revalidatePath(`/settings/integrations/${id}`)
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Remove connection". */
export async function removeInfraAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await removeInfra(org.id, id)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('remove_infra', { id })
  revalidatePath('/settings/integrations')
  redirect('/settings/integrations')
}
