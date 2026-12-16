'use server'

import { checkMetricAlert, deleteMetricAlert, saveMetricAlert } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { metricAlertInputOf } from '@/lib/metric-alerts'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

async function productOf(slug: unknown) {
  const { org, user } = await requireManager()
  if (typeof slug !== 'string' || !slug) return null
  const project = await getProjectBySlug(services().db, org.id, slug)
  return project ? { org, user, project } : null
}

function json(text: FormDataEntryValue | null) {
  try {
    return JSON.parse(typeof text === 'string' ? text : '[]')
  } catch {
    return []
  }
}

/** "New alert" and "Save" on a metric alert of a product's Metrics. */
export async function saveMetricAlertAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('metricsArea.errors')
  const found = await productOf(formData.get('slug'))
  if (!found) return { error: t('notFound') }
  const input = metricAlertInputOf(
    {
      name: formData.get('name'),
      metric: formData.get('metric'),
      filters: json(formData.get('filters')),
      agg: formData.get('agg'),
      groupBy: formData.get('groupBy'),
      comparison: formData.get('comparison'),
      threshold: formData.get('threshold'),
      windowMinutes: formData.get('windowMinutes'),
      level: formData.get('level'),
      enabled: formData.get('enabled') === 'on',
    },
    formData.get('scope') === 'all' ? null : found.project.id,
  )
  const wrong = checkMetricAlert(input)
  if (wrong) return { error: t(wrong) }
  const id = typeof formData.get('id') === 'string' ? String(formData.get('id')) : undefined
  const saved = await saveMetricAlert(
    services().db,
    found.org.id,
    input,
    found.user.id,
    id || undefined,
  )
  if (!saved) return { error: t('notFound') }
  await audit(
    'save_metric_alert',
    { id: id || null, name: input.name, projectId: input.projectId ?? found.project.id },
    { ...input },
  )
  revalidatePath(`/p/${found.project.slug}/logs/metrics`)
  return { done: true }
}

/** "Delete" on a metric alert. Its open emergencies close without a message. */
export async function deleteMetricAlertAction(formData: FormData) {
  const found = await productOf(formData.get('slug'))
  if (!found) return
  const id = String(formData.get('id') ?? '')
  const gone = await deleteMetricAlert(services().db, found.org.id, id)
  if (gone !== false) await audit('delete_metric_alert', { id, projectId: found.project.id })
  revalidatePath(`/p/${found.project.slug}/logs/metrics`)
}
