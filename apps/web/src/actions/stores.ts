'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { requireManager } from '@/server/session'
import {
  addVendorNumber,
  connectStore,
  removeStore,
  removeVendorNumber,
  type StoreError,
  setAppsProduct,
  updateStoreKey,
} from '@/server/stores'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

/** The .p8 file chosen, or the key pasted as text. */
async function keyOf(formData: FormData): Promise<string> {
  const file = formData.get('p8')
  if (file && typeof file !== 'string' && file.size > 0 && file.size < 20_000)
    return (await file.text()).trim()
  return text(formData.get('privateKey'))
}

async function errorText(error: StoreError, message?: string) {
  const t = await getTranslations('stores.errors')
  if (message && error === 'key') return t('keyWith', { message })
  if (message && error === 'request') return t('requestWith', { message })
  if (message && error === 'vendorRefused') return t('vendorRefusedWith', { message })
  return t(error)
}

/** "Connect" in the Connect App Store Connect dialog. */
export async function connectStoreAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const result = await connectStore(org.id, {
    platform: text(formData.get('platform')) || 'app-store-connect',
    issuerId: text(formData.get('issuerId')),
    keyId: text(formData.get('keyId')),
    privateKey: await keyOf(formData),
    name: text(formData.get('name')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('connect_store', {
    id: result.id,
    name: text(formData.get('name')) || 'App Store Connect',
  })
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Change key" on the account's page. */
export async function updateStoreKeyAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await updateStoreKey(org.id, id, {
    issuerId: text(formData.get('issuerId')),
    keyId: text(formData.get('keyId')),
    privateKey: await keyOf(formData),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('update_store_key', { id })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** The product of an app: saved at once, and Apple asked for its reports. */
export async function setStoreAppProductAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const apps = formData
    .getAll('app')
    .map((v) => (typeof v === 'string' ? v : ''))
    .filter(Boolean)
  const product = text(formData.get('product'))
  const result = await setAppsProduct(org.id, id, apps, product || null)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_store_app_product', { id }, { items: apps, product: product || null })
  revalidatePath(`/settings/integrations/${id}`)
  revalidatePath('/', 'layout')
  if (result.requestError) return { error: await errorText('request', result.requestError) }
  return { done: true }
}

/** "Add vendor number": checked with Apple, then its sales go to Money. */
export async function addStoreVendorAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await addVendorNumber(org.id, id, text(formData.get('vendor')))
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit('set_store_vendor_numbers', { id }, { added: result.number })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** "Remove" beside a vendor number. */
export async function removeStoreVendorAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const number = text(formData.get('vendor'))
  const result = await removeVendorNumber(org.id, id, number)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_store_vendor_numbers', { id }, { removed: number })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** "Remove account". */
export async function removeStoreAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await removeStore(org.id, id)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('remove_store', { id })
  revalidatePath('/settings/integrations')
  redirect('/settings/integrations')
}
