'use server'

import {
  addChartNote,
  deleteChartNote,
  getChartNote,
  getOrganizationSettings,
  zonedInstant,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireOperator, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

/**
 * "Add note" on the charts. The time is read in the organization's zone, as
 * the charts show it. A note for every product needs access to every product.
 */
export async function addChartNoteAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('chartNotes')
  const { org, user } = await requireOperator()
  const { access } = await requireOrg()
  const { db } = services()
  const text = String(formData.get('text') ?? '').trim()
  const local = String(formData.get('at') ?? '')
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(local)
  if (!text || !match) return { error: t('checkFields') }
  const productId = String(formData.get('product') ?? '')
  if (productId) {
    const visible = await listProjects(db, org.id)
    if (!visible.some((p) => p.id === productId)) return { error: t('checkFields') }
  } else if (access !== null) return { error: t('everyProductDenied') }
  const settings = await getOrganizationSettings(db, org.id)
  const at = zonedInstant(match[1] as string, match[2] as string, settings.timeZone)
  const id = await addChartNote(db, org.id, { projectId: productId || null, at, text }, user.id)
  await audit('add_chart_note', { id, name: text, projectId: productId || null }, { at })
  revalidatePath('/', 'layout')
  return { done: true }
}

export async function deleteChartNoteAction(formData: FormData) {
  const { org } = await requireOperator()
  const { access } = await requireOrg()
  const { db } = services()
  const note = await getChartNote(db, org.id, String(formData.get('id') ?? ''))
  if (!note) return
  if (note.projectId ? access !== null && !access.includes(note.projectId) : access !== null) return
  await deleteChartNote(db, org.id, note.id)
  await audit('delete_chart_note', { id: note.id, name: note.text, projectId: note.projectId })
  revalidatePath('/', 'layout')
}
