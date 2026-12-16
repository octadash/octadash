'use server'

import {
  checkUsagePrice,
  deleteUsagePrice,
  getOrganizationSettings,
  listUsagePrices,
  saveUsagePrice,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { dayIn } from '@/lib/period'
import { usagePriceInputOf } from '@/lib/usage-prices'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug, listProjects } from '@/server/visible'

async function productOf(slug: unknown) {
  const { org, user } = await requireManager()
  if (typeof slug !== 'string' || !slug) return null
  const project = await getProjectBySlug(services().db, org.id, slug)
  return project ? { org, user, project } : null
}

/**
 * "New price" and "Save" on Prices and free tiers of Set up Costs. The terms
 * hold from the start of the current period; closed periods keep theirs.
 */
export async function saveUsagePriceAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('usagePrices.errors')
  const found = await productOf(formData.get('slug'))
  if (!found) return { error: t('notFound') }
  const { db } = services()
  const [projects, prices, settings] = await Promise.all([
    listProjects(db, found.org.id),
    listUsagePrices(db, found.org.id),
    getOrganizationSettings(db, found.org.id),
  ])
  const known = new Set(projects.map((p) => p.id))
  const products =
    formData.get('every') === 'on'
      ? []
      : formData
          .getAll('products')
          .map(String)
          .filter((id) => known.has(id))
  if (formData.get('every') !== 'on' && products.length === 0) return { error: t('products') }
  const input = usagePriceInputOf({
    provider: formData.get('provider'),
    item: formData.get('item'),
    account: formData.get('account'),
    products,
    unitPrice: formData.get('unitPrice'),
    currency: formData.get('currency'),
    freeQuantity: formData.get('freeQuantity'),
    freeAmount: formData.get('freeAmount'),
    resetDay: formData.get('resetDay'),
    warn: formData.get('warn'),
  })
  const id =
    typeof formData.get('id') === 'string' ? String(formData.get('id')) || undefined : undefined
  const wrong = checkUsagePrice(input, prices, id)
  if (wrong) return { error: t(wrong) }
  const saved = await saveUsagePrice(db, found.org.id, input, {
    id,
    from: dayIn(new Date(), settings.timeZone),
    userId: found.user.id,
  })
  if (!saved) return { error: t('notFound') }
  await audit(
    'set_usage_price',
    { id: id ?? null, name: [input.provider, input.item].filter(Boolean).join(' · ') },
    { ...input },
  )
  revalidatePath(`/p/${found.project.slug}/costs`, 'layout')
  return { done: true }
}

/** "Delete" on a price: its uses count at the amounts the apps sent again. */
export async function deleteUsagePriceAction(formData: FormData) {
  const found = await productOf(formData.get('slug'))
  if (!found) return
  const id = String(formData.get('id') ?? '')
  await deleteUsagePrice(services().db, found.org.id, id)
  await audit('delete_usage_price', { id, projectId: found.project.id })
  revalidatePath(`/p/${found.project.slug}/costs`, 'layout')
}
