'use server'

import { deleteAction, saveAction } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { audit, auditIncidents } from '@/server/audit-panel'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { runEmergencyAction } from '@/server/run-action'
import { requireManager, requireOperator } from '@/server/session'
import { getProjectBySlug, visibleIncidents } from '@/server/visible'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const actionSchema = z.object({
  slug: z.string(),
  id: z.string().optional().default(''),
  name: z.string().trim().min(1).max(80),
  note: z.string().trim().max(500).optional().default(''),
  method: z.enum(['POST', 'PUT', 'GET']),
  url: z.string().trim().max(2000),
  headerName: z
    .string()
    .trim()
    .max(80)
    .regex(/^[A-Za-z0-9-]*$/)
    .optional()
    .default(''),
  /** Blank keeps the saved value; the "remove" box clears it. */
  headerValue: z.string().max(4000).optional().default(''),
  removeSecret: z.string().optional(),
  body: z.string().max(4000).optional().default(''),
})

/** Adds or changes a safe action of a product (owners and admins). */
export async function saveActionFormAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('emergencyActions.errors')
  const { org, user } = await requireManager()
  const parsed = actionSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('fields') }
  const input = parsed.data
  let url: URL
  try {
    url = new URL(input.url)
  } catch {
    return { error: t('url') }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: t('url') }
  if (input.body.trim()) {
    try {
      JSON.parse(input.body)
    } catch {
      return { error: t('body') }
    }
  }
  const { db, env } = services()
  const project = await getProjectBySlug(db, org.id, input.slug)
  if (!project) return { error: t('notFound') }
  const editing = UUID.test(input.id)
  const headerValue = input.removeSecret
    ? null
    : input.headerValue.trim()
      ? input.headerValue.trim()
      : editing
        ? undefined
        : null
  const id = await saveAction(
    db,
    org.id,
    project.id,
    {
      id: editing ? input.id : undefined,
      name: input.name,
      note: input.note,
      method: input.method,
      url: url.toString(),
      headerName: input.headerName || null,
      headerValue,
      body: input.body,
    },
    { secret: env.OCTADASH_SECRET, userId: user.id },
  )
  if (!id) return { error: t('notFound') }
  // The address and method are kept in the log; the secret never.
  await audit(
    'save_action',
    { id, name: input.name.trim(), projectId: project.id },
    {
      method: input.method,
      url: `${url.origin}${url.pathname}`,
      header: input.headerName || null,
      secretChanged: headerValue !== undefined,
    },
  )
  revalidatePath('/', 'layout')
  return { done: true }
}

export async function deleteActionFormAction(formData: FormData): Promise<void> {
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  if (!UUID.test(id)) return
  const deleted = await deleteAction(services().db, org.id, id)
  if (deleted)
    await audit('delete_action', { id, name: deleted.name, projectId: deleted.project_id })
  revalidatePath('/', 'layout')
}

export type RunState = { ok: boolean; text: string } | undefined

/**
 * A person runs a safe action on an emergency. Viewers cannot; a member only
 * on the products they see. The same action runs once a minute per emergency.
 */
export async function runActionFormAction(_: RunState, formData: FormData): Promise<RunState> {
  const t = await getTranslations('emergencyActions')
  const { org, user } = await requireOperator()
  const incidentId = String(formData.get('incident') ?? '')
  const actionId = String(formData.get('action') ?? '')
  if (!UUID.test(incidentId) || !UUID.test(actionId))
    return { ok: false, text: t('errors.notFound') }
  const { db } = services()
  if ((await visibleIncidents(db, org.id, [incidentId])).length === 0)
    return { ok: false, text: t('errors.notFound') }
  const incident = await db
    .selectFrom('incident')
    .select(['id', 'project_id'])
    .where('org_id', '=', org.id)
    .where('id', '=', incidentId)
    .executeTakeFirst()
  if (!incident) return { ok: false, text: t('errors.notFound') }
  const result = await runEmergencyAction({
    orgId: org.id,
    actionId,
    incident,
    userId: user.id,
    via: 'panel',
  })
  if ('refused' in result)
    return { ok: false, text: t(result.refused === 'recent' ? 'errors.recent' : 'errors.notFound') }
  await auditIncidents('run_action', [incidentId], {
    action: actionId,
    ok: result.ok,
    status: result.status,
  })
  await tellLive(org.id, 'incidents')
  revalidatePath('/', 'layout')
  return {
    ok: result.ok,
    text: result.status
      ? t(result.ok ? 'ranOk' : 'ranFailed', { status: result.status })
      : t('ranError', { detail: result.detail }),
  }
}
