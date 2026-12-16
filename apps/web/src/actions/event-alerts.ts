'use server'

import { checkEventAlert, deleteEventAlert, getSegment, saveEventAlert } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { eventAlertInputOf } from '@/lib/event-alerts'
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

/**
 * "New alert" and "Save" on an event alert of Set up Product usage. "Every
 * product" makes it watch each product of the organization on its own.
 */
export async function saveEventAlertAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('eventAlerts.errors')
  const found = await productOf(formData.get('slug'))
  if (!found) return { error: t('notFound') }
  const input = eventAlertInputOf(
    {
      name: formData.get('name'),
      event: formData.get('event'),
      filters: json(formData.get('filters')),
      measure: formData.get('measure'),
      measureProperty: formData.get('measureProperty'),
      comparison: formData.get('comparison'),
      threshold: formData.get('threshold'),
      windowMinutes: formData.get('windowMinutes'),
      level: formData.get('level'),
      enabled: formData.get('enabled') === 'on',
      segment: formData.get('segment'),
    },
    formData.get('scope') === 'all' ? null : found.project.id,
  )
  const wrong = checkEventAlert(input)
  if (wrong) return { error: t(wrong) }
  const id = typeof formData.get('id') === 'string' ? String(formData.get('id')) : undefined
  const { db } = services()
  if (input.segmentId) {
    const segment = await getSegment(db, found.org.id, input.segmentId)
    if (segment?.projectId !== input.projectId) return { error: t('notFound') }
  }
  const saved = await saveEventAlert(db, found.org.id, input, found.user.id, id || undefined)
  if (!saved) return { error: t('notFound') }
  await audit(
    'save_event_alert',
    { id: id || null, name: input.name, projectId: input.projectId ?? found.project.id },
    { ...input },
  )
  revalidatePath(`/p/${found.project.slug}/usage/setup`)
  return { done: true }
}

/** "Delete" on an event alert. Its open emergencies close without a message. */
export async function deleteEventAlertAction(formData: FormData) {
  const found = await productOf(formData.get('slug'))
  if (!found) return
  const id = String(formData.get('id') ?? '')
  const gone = await deleteEventAlert(services().db, found.org.id, id)
  if (gone !== false) await audit('delete_event_alert', { id, projectId: found.project.id })
  revalidatePath(`/p/${found.project.slug}/usage/setup`)
}
