'use server'

import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager, requireOperator } from '@/server/session'
import {
  connectTracker,
  openExternalIssue,
  removeTracker,
  type TrackerFailure,
} from '@/server/trackers'
import { seesIssue, visibleIncidents } from '@/server/visible'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function errorText(error: TrackerFailure, message?: string) {
  const t = await getTranslations('trackers.errors')
  return message && error === 'token' ? t('refused', { message }) : t(error)
}

/** "Connect" in the Connect a tracker dialog. */
export async function connectTrackerAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const result = await connectTracker(org.id, {
    tracker: text(formData.get('tracker')),
    token: text(formData.get('token')),
    place: text(formData.get('place')),
    site: text(formData.get('site')),
    email: text(formData.get('email')),
    issueType: text(formData.get('issueType')),
    name: text(formData.get('name')),
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit(
    'connect_issue_tracker',
    { id: result.id, name: text(formData.get('name')) || null },
    {
      tracker: text(formData.get('tracker')),
    },
  )
  revalidatePath('/settings/integrations')
  return { done: true }
}

/** "Remove" on a tracker's row. */
export async function removeTrackerAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = text(formData.get('connection'))
  const result = await removeTracker(org.id, id)
  if (!result.ok) return { error: await errorText(result.error) }
  await audit('remove_issue_tracker', { id })
  revalidatePath('/settings/integrations')
  return { done: true }
}

/** "Open issue" on an error issue or an emergency: anyone but a viewer, on products they see. */
export async function openExternalIssueAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org, user } = await requireOperator()
  const subject = text(formData.get('subject')) === 'emergency' ? 'emergency' : 'issue'
  const subjectId = text(formData.get('subjectId'))
  const seen =
    subject === 'emergency'
      ? (await visibleIncidents(services().db, org.id, [subjectId])).length > 0
      : await seesIssue(services().db, org.id, subjectId)
  if (!seen) return { error: await errorText('subject') }
  const result = await openExternalIssue(org.id, {
    connection: text(formData.get('connection')),
    subject,
    subjectId,
    title: text(formData.get('title')),
    body: text(formData.get('body')),
    createdBy: user.name || 'Someone',
  })
  if (!result.ok) return { error: await errorText(result.error, result.message) }
  await audit(
    'open_tracker_issue',
    { id: subjectId, name: text(formData.get('title')) || null },
    { subject, url: result.url },
  )
  const back = text(formData.get('path'))
  if (back.startsWith('/')) revalidatePath(back)
  return { done: true }
}
