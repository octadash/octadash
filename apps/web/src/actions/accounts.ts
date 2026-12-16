'use server'

import { encryptSecret } from '@octadash/core'
import { getConnection, markConnection, saveFixedCost, updateConnection } from '@octadash/db'
import { costProvider } from '@octadash/integrations'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { billFrom, partsOf } from '@/lib/accounts'
import { accountGroup, applyAccountParts, removeAccount } from '@/server/accounts'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { listProjects } from '@/server/visible'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function accountOf(id: unknown) {
  const { org } = await requireManager()
  if (typeof id !== 'string' || !id) return null
  const connection = await getConnection(services().db, org.id, id)
  if (!connection || !accountGroup(connection.integration)) return null
  return { org, connection }
}

/**
 * "Save" on an account's page: which product takes each of its projects or
 * keys, and who shares the rest. Products left with no part leave the
 * account. Holds from today on; past days keep the division they had.
 */
export async function saveAccountPartsAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('accounts')
  const found = await accountOf(formData.get('connection'))
  if (!found || accountGroup(found.connection.integration) === 'money')
    return { error: t('errors.notFound') }
  const { org, connection } = found
  const projects = await listProjects(services().db, org.id)
  const { split, shares } = partsOf(formData, new Set(projects.map((p) => p.id)))
  await applyAccountParts(org.id, connection.id, split, shares)
  await audit('share_cost', { id: connection.id, name: connection.name }, { split, shares })
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Rename": the account's own name, to tell two accounts of one provider apart. */
export async function renameAccountAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('accounts')
  const found = await accountOf(formData.get('connection'))
  if (!found) return { error: t('errors.notFound') }
  const name = text(formData.get('name')).slice(0, 80)
  if (!name) return { error: t('errors.name') }
  await updateConnection(services().db, found.org.id, found.connection.id, { name })
  await audit(
    accountGroup(found.connection.integration) === 'money'
      ? 'rename_money_connection'
      : 'rename_cost_connection',
    { id: found.connection.id, name },
    { before: found.connection.name },
  )
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Update key" of a provider read with a key; checked first, then read again now. */
export async function accountKeyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('accounts')
  const found = await accountOf(formData.get('connection'))
  const provider = found ? costProvider(found.connection.integration) : undefined
  if (!found || !provider) return { error: t('errors.notFound') }
  const key = text(formData.get('key'))
  if (!key) return { error: t('errors.noKey') }
  let result: { ok: boolean; message?: string }
  try {
    result = await provider.check({ key }, { fetch, signal: AbortSignal.timeout(15_000) })
  } catch (err) {
    result = { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
  if (!result.ok) return { error: t('errors.key', { message: result.message ?? '' }) }
  const { db, env } = services()
  await updateConnection(db, found.org.id, found.connection.id, {
    secrets: JSON.stringify({ key: encryptSecret(key, env.OCTADASH_SECRET) }),
    keyHint: key.slice(-4),
  })
  await markConnection(db, found.connection.id, { status: 'importing', lastError: null })
  await audit('update_cost_key', { id: found.connection.id, name: found.connection.name })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Remove account": the connection goes, with every cost or payment read
 * from it, for every product it served. Products left with nothing in that
 * area go back to "not set up".
 */
export async function removeAccountAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('accounts')
  const found = await accountOf(formData.get('connection'))
  if (!found) return { error: t('errors.notFound') }
  if (text(formData.get('confirm')) !== found.connection.name)
    return { error: t('errors.confirm', { name: found.connection.name }) }
  await removeAccount(found.org.id, found.connection)
  await audit(
    accountGroup(found.connection.integration) === 'money'
      ? 'remove_money_connection'
      : 'remove_cost_connection',
    { id: found.connection.id, name: found.connection.name },
  )
  revalidatePath('/', 'layout')
  redirect('/settings/integrations')
}

/** "Change the bill" of a fixed account: name, amount, currency, how often and since when. */
export async function accountBillAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('accounts')
  const found = await accountOf(formData.get('connection'))
  if (found?.connection.integration !== 'fixed') return { error: t('errors.notFound') }
  const bill = billFrom(formData)
  if ('error' in bill) return { error: t(`errors.${bill.error}`) }
  const { db } = services()
  const name = text(formData.get('name')).slice(0, 80)
  if (name && name !== found.connection.name)
    await updateConnection(db, found.org.id, found.connection.id, { name })
  await saveFixedCost(db, found.org.id, { connectionId: found.connection.id, ...bill })
  await audit(
    'update_fixed_cost',
    { id: found.connection.id, name: name || found.connection.name },
    { ...bill },
  )
  revalidatePath('/', 'layout')
  return { done: true }
}
