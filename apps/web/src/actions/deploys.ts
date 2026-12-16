'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import {
  connectDeploys,
  type DeployError,
  removeDeploys,
  setDeploySecret,
  setTargetsProduct,
} from '@/server/deploys'
import { requireManager } from '@/server/session'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function errorText(error: DeployError) {
  const t = await getTranslations('deploys.errors')
  return t(error)
}

/** "Connect" in the Connect GitHub or Vercel dialog: makes the webhook address. */
export async function connectDeploysAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const result = await connectDeploys(org.id, {
    platform: text(formData.get('platform')),
    name: text(formData.get('name')),
  })
  if (!result.ok) return { error: await errorText(result.error) }
  await audit(
    'connect_deploys',
    { id: result.id, name: text(formData.get('name')) || null },
    {
      platform: text(formData.get('platform')),
    },
  )
  revalidatePath('/settings/integrations')
  redirect(`/settings/integrations/${result.id}`)
}

/** "Paste Vercel's secret" on a connection's page. */
export async function setDeploySecretAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await setDeploySecret(org.id, id, text(formData.get('secret')))
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('update_deploy_secret', { id })
  revalidatePath(`/settings/integrations/${id}`)
  return { done: true }
}

/** The product of a repository or project, and of every deploy it sent. */
export async function setDeployProductAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const targets = formData
    .getAll('target')
    .map((v) => (typeof v === 'string' ? v : ''))
    .filter(Boolean)
  const product = text(formData.get('product'))
  const result = await setTargetsProduct(org.id, id, targets, product || null)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('set_deploy_target_product', { id }, { targets, product: product || null })
  revalidatePath(`/settings/integrations/${id}`)
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Remove connection". */
export async function removeDeploysAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await removeDeploys(org.id, id)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('remove_deploy_connection', { id })
  revalidatePath('/settings/integrations')
  redirect('/settings/integrations')
}
