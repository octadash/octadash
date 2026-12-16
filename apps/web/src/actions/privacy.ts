'use server'

import { personId } from '@octadash/core'
import { erasePerson, recordPersonDeletion } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

/**
 * Product settings › Privacy: deletes one person's data from the product, by
 * the id the app sends for them, and keeps the record (who, when, what was
 * found; the person only as their hash). Owners and admins only.
 */
export async function deletePersonAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const tp = await getTranslations('productSettings.privacy')
  const { org, user } = await requireManager()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, String(formData.get('slug') ?? ''))
  if (!project) return { error: t('notFound') }
  const id = String(formData.get('person') ?? '').trim()
  if (!id || id.length > 200) return { error: tp('idNeeded') }
  const rows = await erasePerson(clickhouse, org.id, project.id, id)
  await recordPersonDeletion(db, {
    orgId: org.id,
    projectId: project.id,
    personHash: personId(project.id, id),
    requestedBy: user.name || user.email,
    rows,
  })
  await audit('delete_person', { name: project.name, projectId: project.id }, { rows })
  revalidatePath(`/p/${project.slug}/settings`)
  const found = Object.values(rows).reduce((sum, n) => sum + n, 0)
  return { done: true, notice: { ok: true, text: tp('deleted', { count: found }) } }
}
