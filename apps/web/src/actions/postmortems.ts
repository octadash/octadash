'use server'

import {
  POSTMORTEM_STATUSES,
  type PostmortemAction,
  type PostmortemStatus,
  savePostmortem,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { getLocale, getTranslations } from 'next-intl/server'
import { auditIncidents } from '@/server/audit-panel'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { beginPostmortemDraft } from '@/server/postmortems'
import { requireOperator } from '@/server/session'
import { visibleIncidents } from '@/server/visible'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface PostmortemInput {
  incidentId: string
  summary: string
  impact: string
  cause: string
  resolution: string
  actions: PostmortemAction[]
  /** Left out to keep the state it has. */
  status?: PostmortemStatus
  /** When the editor last read it (ISO); null when there was none yet. */
  since: string | null
}

export type PostmortemSaved =
  { ok: true; updatedAt: string; status: PostmortemStatus } | { ok: false; error: string }

const str = (value: unknown) => (typeof value === 'string' ? value : '')

/** Saves what people wrote, and moves it between draft, review and done. */
export async function savePostmortemAction(input: PostmortemInput): Promise<PostmortemSaved> {
  const t = await getTranslations('postmortem.errors')
  const { org, user } = await requireOperator()
  const id = str(input.incidentId)
  if (!UUID.test(id)) return { ok: false, error: t('notFound') }
  const { db } = services()
  if ((await visibleIncidents(db, org.id, [id])).length === 0)
    return { ok: false, error: t('notFound') }
  const status =
    input.status && POSTMORTEM_STATUSES.includes(input.status) ? input.status : undefined
  const since = input.since === null ? null : new Date(str(input.since))
  if (since && Number.isNaN(since.getTime())) return { ok: false, error: t('changed') }
  const saved = await savePostmortem(db, {
    orgId: org.id,
    incidentId: id,
    userId: user.id,
    summary: str(input.summary),
    impact: str(input.impact),
    cause: str(input.cause),
    resolution: str(input.resolution),
    actions: Array.isArray(input.actions) ? input.actions : [],
    status,
    since,
  })
  if (!saved.ok) return { ok: false, error: t(saved.reason) }
  await auditIncidents('save_postmortem', [id], status ? { status } : undefined)
  await tellLive(org.id, 'incidents')
  revalidatePath('/', 'layout')
  return {
    ok: true,
    updatedAt: saved.postmortem.updatedAt.toISOString(),
    status: saved.postmortem.status,
  }
}

/**
 * Saves what is written, then asks the organization's AI to draft the parts
 * still empty. The draft arrives on the page when it is ready.
 */
export async function draftPostmortemAction(input: PostmortemInput): Promise<PostmortemSaved> {
  const saved = await savePostmortemAction({ ...input, status: undefined })
  if (!saved.ok) return saved
  const t = await getTranslations('ai.explain')
  const { org, user, access } = await requireOperator()
  const { result, run } = await beginPostmortemDraft(
    org.id,
    input.incidentId,
    user.id,
    access,
    await getLocale(),
  )
  if (!result.ok)
    return { ok: false, error: t(result.reason === 'running' ? 'alreadyRunning' : result.reason) }
  await auditIncidents('draft_postmortem', [input.incidentId])
  await tellLive(org.id, 'incidents')
  if (run) after(run)
  revalidatePath('/', 'layout')
  return saved
}
