'use server'

import {
  closeIncident,
  MANUAL_DESCRIPTION_MAX,
  MANUAL_TITLE_MAX,
  openManualIncident,
  takeIncidents,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit, auditIncidents } from '@/server/audit-panel'
import { noteOnEmergency } from '@/server/comments'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { requireOperator, sees } from '@/server/session'
import { visibleIncidents } from '@/server/visible'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOTE_MAX = 2000

/**
 * "Take over" on one emergency, or "I'm on these too" on the ones ticked
 * beside it. Any member can (not a viewer): whoever is awake fixes it.
 */
export async function takeEmergenciesAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireOperator()
  const ids = formData
    .getAll('incident')
    .map(String)
    .filter((id) => UUID.test(id))
  if (ids.length === 0) return { error: t('pickOne') }
  const { db } = services()
  const mine = await visibleIncidents(db, org.id, ids)
  if (mine.length === 0) return { error: t('notFound') }
  const taken = await takeIncidents(db, org.id, mine, user.id, new Date())
  if (taken.length > 0) await tellLive(org.id, 'incidents')
  await auditIncidents('take_emergencies', taken)
  revalidatePath('/', 'layout')
  return { done: true }
}

/** A team note on the emergency's record. */
export async function addNoteAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireOperator()
  const id = String(formData.get('incident') ?? '')
  const body = String(formData.get('note') ?? '').trim()
  if (!UUID.test(id) || !body) return { error: t('writeNote') }
  if (body.length > NOTE_MAX) return { error: t('noteTooLong', { max: NOTE_MAX }) }
  if ((await visibleIncidents(services().db, org.id, [id])).length === 0) {
    return { error: t('notFound') }
  }
  const added = await noteOnEmergency({
    orgId: org.id,
    author: { id: user.id, name: user.name?.trim() || user.email },
    incidentId: id,
    body,
    mentionIds: formData
      .getAll('mention')
      .map(String)
      .filter((m) => UUID.test(m)),
  })
  if (!added) return { error: t('checkFields') }
  await auditIncidents('add_emergency_note', [id], {
    note: body,
    ...(added.mentioned.length > 0 ? { mentioned: added.mentioned.map((m) => m.name) } : {}),
  })
  await tellLive(org.id, 'incidents')
  revalidatePath('/', 'layout')
  return { done: true }
}

/** "Close anyway": ends it by hand, with why, for a false alarm or a fix the checks don't see yet. */
export async function closeEmergencyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireOperator()
  const id = String(formData.get('incident') ?? '')
  const note = String(formData.get('note') ?? '').trim()
  if (!UUID.test(id) || !note) return { error: t('writeWhy') }
  if (note.length > NOTE_MAX) return { error: t('noteTooLong', { max: NOTE_MAX }) }
  if ((await visibleIncidents(services().db, org.id, [id])).length === 0) {
    return { error: t('notFound') }
  }
  const closed = await closeIncident(services().db, org.id, id, user.id, note, new Date())
  if (closed) await auditIncidents('close_emergency', [id], { note })
  await tellLive(org.id, 'incidents')
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Open an incident": something no check sees, opened by hand on one product.
 * Any member can. It is told on the channels and escalates like any
 * emergency, unless the person takes it; then the page shows it.
 */
export async function openIncidentAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('incidents.open.errors')
  const { org, user, access } = await requireOperator()
  const projectId = String(formData.get('product') ?? '')
  const title = String(formData.get('title') ?? '').trim()
  const description = String(formData.get('description') ?? '').trim()
  const level = formData.get('level') === 'signal' ? 'signal' : 'emergency'
  if (!UUID.test(projectId) || !sees(access, projectId)) return { error: t('product') }
  if (!title) return { error: t('title') }
  if (title.length > MANUAL_TITLE_MAX)
    return { error: t('titleTooLong', { max: MANUAL_TITLE_MAX }) }
  if (description.length > MANUAL_DESCRIPTION_MAX) {
    return { error: t('descriptionTooLong', { max: MANUAL_DESCRIPTION_MAX }) }
  }
  const { db } = services()
  const opened = await openManualIncident(db, {
    orgId: org.id,
    projectId,
    userId: user.id,
    userName: user.name,
    title,
    description,
    level,
    take: formData.get('take') === 'on',
    at: new Date(),
  })
  if (!opened) return { error: t('product') }
  await audit(
    'open_incident',
    { id: opened.id, name: title, projectId: opened.project_id },
    { level },
  )
  const project = await db
    .selectFrom('project')
    .select('slug')
    .where('id', '=', opened.project_id)
    .executeTakeFirstOrThrow()
  await tellLive(org.id, 'incidents')
  revalidatePath('/', 'layout')
  redirect(`/p/${project.slug}/emergencies/${opened.id}`)
}
