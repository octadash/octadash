'use server'

import { checkGoal, deleteGoal, GOAL_KINDS, type GoalKind, getGoal, saveGoal } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireOperator } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value.trim() : '')

async function productOf(slug: string) {
  const { org, user } = await requireOperator()
  const project = await getProjectBySlug(services().db, org.id, slug)
  return project ? { org, user, project } : null
}

function refresh(slug: string) {
  revalidatePath(`/p/${slug}/traffic`)
  revalidatePath('/all/traffic')
  revalidatePath('/g', 'layout')
}

/** "New goal" and "Edit" on a goal of the Traffic page. Anyone but a viewer. */
export async function saveGoalAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('traffic.goals.errors')
  const found = await productOf(text(formData.get('slug')))
  if (!found) return { error: t('notFound') }
  const kind = text(formData.get('kind'))
  const input = {
    name: text(formData.get('name')),
    kind: ((GOAL_KINDS as readonly string[]).includes(kind) ? kind : 'page') as GoalKind,
    match: text(formData.get('match')),
  }
  const wrong = checkGoal(input)
  if (wrong) return { error: t(wrong) }
  const id = text(formData.get('id')) || undefined
  const goal = await saveGoal(
    services().db,
    found.org.id,
    found.project.id,
    input,
    found.user.name?.trim() || found.user.email,
    id,
  )
  if (goal === null) return { error: t('notFound') }
  if (typeof goal === 'string') return { error: t(goal) }
  await audit(
    'save_goal',
    { id: goal.id, name: goal.name, projectId: found.project.id },
    { kind: goal.kind, match: goal.match },
  )
  refresh(found.project.slug)
  return { done: true }
}

export async function deleteGoalAction(formData: FormData) {
  const found = await productOf(text(formData.get('slug')))
  if (!found) return
  const { db } = services()
  const goal = await getGoal(db, found.org.id, text(formData.get('id')))
  if (!goal || goal.projectId !== found.project.id) return
  await deleteGoal(db, found.org.id, goal.id)
  await audit(
    'delete_goal',
    { id: goal.id, name: goal.name, projectId: found.project.id },
    {
      kind: goal.kind,
      match: goal.match,
    },
  )
  refresh(found.project.slug)
}
