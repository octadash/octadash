'use server'

import {
  addOverride,
  deleteOverride,
  deletePolicy,
  deleteSchedule,
  listChannels,
  listOverrides,
  listSchedules,
  orgMemberIds,
  rotateCalendarFeed,
  savePolicy,
  saveSchedule,
  stopCalendarFeed,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { overrideSpanOf, policyInputOf, scheduleInputOf } from '@/lib/oncall'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import {
  canManage,
  canOperate,
  requireManager,
  requireOrg,
  requireWholeOrg,
} from '@/server/session'

const PAGE = '/settings/on-call'

function jsonOf(value: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(value ?? ''))
  } catch {
    return null
  }
}

/** Creates or changes a schedule: who takes turns, in order, and when they hand over. */
export async function saveScheduleAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const t = await getTranslations('onCall.errors')
  const { db } = services()
  // Every layer comes as JSON from the dialog, the schedule's own rotation first.
  const all = jsonOf(formData.get('layers'))
  const [base, ...layers] = Array.isArray(all) ? (all as Record<string, unknown>[]) : []
  const checked = scheduleInputOf(
    { ...(base ?? {}), name: formData.get('name'), layers },
    await orgMemberIds(db, org.id),
  )
  if ('error' in checked) {
    const error = t(checked.error)
    return { error: checked.layer ? t('inLayer', { n: checked.layer, error }) : error }
  }
  const id = String(formData.get('id') ?? '') || null
  const saved = await saveSchedule(db, org.id, id, checked.value)
  if (!saved) return { error: t('notFound') }
  await audit(
    'save_schedule',
    { id: id ?? undefined, name: checked.value.name },
    { new: !id, layers: checked.value.layers.length + 1 },
  )
  revalidatePath(PAGE)
  return { done: true }
}

export async function deleteScheduleAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  if (await deleteSchedule(services().db, org.id, id)) await audit('delete_schedule', { id })
  revalidatePath(PAGE)
  return { done: true }
}

/**
 * Someone covers part of a schedule. Owners and admins set it for anyone; a
 * member can put themselves in (taking a turn for someone).
 */
export async function addOverrideAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org, user } = await requireWholeOrg()
  const t = await getTranslations('onCall.errors')
  if (!canOperate(org.role)) return { error: t('onlyYou') }
  const { db } = services()
  const scheduleId = String(formData.get('scheduleId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  if (!canManage(org.role) && userId !== user.id) return { error: t('onlyYou') }
  const schedule = (await listSchedules(db, org.id)).find((s) => s.id === scheduleId)
  if (!schedule) return { error: t('notFound') }
  if (!(await orgMemberIds(db, org.id)).has(userId)) return { error: t('notMember') }
  const span = overrideSpanOf(formData.get('from'), formData.get('to'), schedule.timeZone)
  if ('error' in span) return { error: t(span.error) }
  const note =
    String(formData.get('note') ?? '')
      .trim()
      .slice(0, 200) || null
  await addOverride(db, org.id, { scheduleId, userId, ...span.value, note, createdBy: user.id })
  await audit(
    'add_override',
    { id: scheduleId, name: schedule.name },
    { userId, from: span.value.startsAt, to: span.value.endsAt },
  )
  revalidatePath(PAGE)
  return { done: true }
}

/** Owners and admins remove any override; a member removes one that is theirs or that they made. */
export async function deleteOverrideAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org, user } = await requireWholeOrg()
  const { db } = services()
  const id = String(formData.get('id') ?? '')
  if (!canOperate(org.role)) {
    const t = await getTranslations('onCall.errors')
    return { error: t('onlyYou') }
  }
  if (!canManage(org.role)) {
    const found = (await listOverrides(db, org.id, new Date(0))).find((o) => o.id === id)
    if (!found || (found.userId !== user.id && found.createdBy !== user.id)) {
      const t = await getTranslations('onCall.errors')
      return { error: t('onlyYou') }
    }
  }
  if (await deleteOverride(db, org.id, id)) await audit('delete_override', { id })
  revalidatePath(PAGE)
  return { done: true }
}

/** Creates or changes an escalation policy. Steps come as JSON from the dialog. */
export async function savePolicyAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const t = await getTranslations('onCall.errors')
  const { db } = services()
  const [schedules, people, channels] = await Promise.all([
    listSchedules(db, org.id),
    orgMemberIds(db, org.id),
    listChannels(db, org.id),
  ])
  const every = formData.get('scope') !== 'some'
  const checked = policyInputOf(
    {
      name: formData.get('name'),
      projectIds: every ? [] : formData.getAll('project'),
      groupIds: every ? [] : formData.getAll('group'),
      steps: jsonOf(formData.get('steps')),
      repeat: formData.get('repeat'),
      enabled: formData.get('enabled') === 'on',
    },
    {
      schedules: new Set(schedules.map((s) => s.id)),
      people,
      channels: new Set(channels.map((c) => c.id)),
    },
  )
  if ('error' in checked) return { error: t(checked.error) }
  if (!every && checked.value.projectIds.length + checked.value.groupIds.length === 0) {
    return { error: t('noScope') }
  }
  const id = String(formData.get('id') ?? '') || null
  const saved = await savePolicy(db, org.id, id, checked.value)
  if (!saved) return { error: t('notFound') }
  await audit(
    'save_escalation_policy',
    { id: id ?? undefined, name: checked.value.name },
    { new: !id },
  )
  revalidatePath(PAGE)
  return { done: true }
}

export async function deletePolicyAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  if (await deletePolicy(services().db, org.id, id)) await audit('delete_escalation_policy', { id })
  revalidatePath(PAGE)
  return { done: true }
}

/** A new private calendar link with the person's own turns; the old one stops. Shown once. */
export async function newCalendarFeedAction(): Promise<{ url: string }> {
  const { org, user } = await requireOrg()
  const { db, env } = services()
  const token = await rotateCalendarFeed(db, org.id, user.id)
  await audit('make_calendar_link')
  revalidatePath(PAGE)
  return { url: `${env.OCTADASH_URL.replace(/\/+$/, '')}/api/calendar/${token}` }
}

export async function stopCalendarFeedAction(_: FormState, __: FormData): Promise<FormState> {
  const { org, user } = await requireOrg()
  await stopCalendarFeed(services().db, org.id, user.id)
  await audit('stop_calendar_link')
  revalidatePath(PAGE)
  return { done: true }
}
