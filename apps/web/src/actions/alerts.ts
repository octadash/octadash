'use server'

import {
  acknowledgeIncidents,
  cleanRunbook,
  INCIDENT_KINDS,
  type IncidentKind,
  listChannels,
  NOTICE_KINDS,
  RULE_DEFAULTS,
  resetRule,
  saveRule,
  saveSummarySettings,
  setRuleRunbook,
  setServiceWatch,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit, auditIncidents } from '@/server/audit-panel'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { requireManager, requireOperator } from '@/server/session'
import { getProjectBySlug, visibleIncidents } from '@/server/visible'

const LEVELS = ['emergency', 'signal', 'off'] as const

/** Saves one rule for the organization, or for one product when the form sends its slug. */
export async function saveRuleAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const { db } = services()
  const kind = String(formData.get('kind') ?? '') as IncidentKind
  if (!INCIDENT_KINDS.includes(kind)) return { error: t('checkFields') }

  const slug = String(formData.get('slug') ?? '')
  let projectId: string | null = null
  if (slug) {
    const project = await getProjectBySlug(db, org.id, slug)
    if (!project) return { error: t('notFound') }
    projectId = project.id
  }
  const path = slug ? `/p/${slug}/settings/rules` : '/settings/alerts'

  if (projectId && formData.get('intent') === 'reset') {
    await resetRule(db, org.id, projectId, kind)
    await audit('set_alert_rule', { name: kind, projectId }, { kind, reset: true })
    revalidatePath(path)
    return { done: true }
  }

  const level = String(formData.get('level') ?? '') as (typeof LEVELS)[number]
  if (!LEVELS.includes(level)) return { error: t('checkFields') }
  // A notice is a message or nothing: "signal" has no meaning for it.
  if (NOTICE_KINDS.includes(kind) && level === 'signal') return { error: t('checkFields') }

  const params: Record<string, number> = {}
  for (const key of Object.keys(RULE_DEFAULTS[kind].params)) {
    const value = Number(formData.get(`param.${key}`))
    // A multiple or a minimum of 0 would fire on every error.
    const min = [
      'times',
      'events',
      'expected',
      'longest',
      'silence',
      'before',
      'errors',
      'watch',
      'checks',
      'fall',
      'expect',
      'after',
      'span',
      'traffic',
      'quiet',
      'usual',
      'cancels',
      'hit',
      'weekly',
    ].includes(key)
      ? 1
      : 0
    if (!Number.isInteger(value) || value < min || value > 1440) return { error: t('checkFields') }
    params[key] = value
  }

  const known = new Set((await listChannels(db, org.id)).map((channel) => channel.id))
  const chosen = formData
    .getAll('channel')
    .map(String)
    .filter((id) => known.has(id))

  const saved = await saveRule(db, org.id, projectId, kind, {
    level,
    params,
    channelIds: chosen.length > 0 ? chosen : null,
  })
  if (!saved) return { error: t('notFound') }
  await audit(
    'set_alert_rule',
    { name: kind, projectId },
    { kind, level, params, channels: chosen.length > 0 ? chosen : 'all' },
  )
  revalidatePath(path)
  return { done: true }
}

/** The organization's runbook for one kind of emergency: what to do when one opens. */
export async function saveRunbookAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const kind = String(formData.get('kind') ?? '') as IncidentKind
  if (!INCIDENT_KINDS.includes(kind) || NOTICE_KINDS.includes(kind)) {
    return { error: t('checkFields') }
  }
  const runbook =
    formData.get('clear') === '1' ? null : cleanRunbook(String(formData.get('runbook') ?? ''))
  if (runbook === undefined) return { error: t('runbookLong') }
  await setRuleRunbook(services().db, org.id, kind, runbook)
  await audit('set_alert_rule', { name: kind }, { kind, runbook })
  revalidatePath('/settings/alerts')
  return { done: true }
}

const WATCH_MODES = ['auto', 'off', 'fixed'] as const

/**
 * How "Service went quiet" watches one service of a product: automatic, off
 * (it logs only when it starts or fails) or after fixed minutes.
 */
export async function saveServiceWatchAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const { db } = services()
  const project = await getProjectBySlug(db, org.id, String(formData.get('slug') ?? ''))
  if (!project) return { error: t('notFound') }
  const service = String(formData.get('service') ?? '').trim()
  const mode = String(formData.get('mode') ?? '') as (typeof WATCH_MODES)[number]
  const minutes = Number(formData.get('minutes'))
  if (!service || service.length > 200 || !WATCH_MODES.includes(mode)) {
    return { error: t('checkFields') }
  }
  if (mode === 'fixed' && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
    return { error: t('checkFields') }
  }
  await setServiceWatch(db, org.id, project.id, service, { mode, minutes })
  await audit('set_service_watch', { name: service, projectId: project.id }, { mode, minutes })
  revalidatePath(`/p/${project.slug}/settings/rules`)
  revalidatePath(`/p/${project.slug}/emergencies`, 'layout')
  return { done: true }
}

/** The daily summary: on or off, its local hour and its channels (none chosen: every one). */
export async function saveSummaryAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const { db } = services()
  const hour = Number(formData.get('hour'))
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { error: t('checkFields') }
  const known = new Set((await listChannels(db, org.id)).map((channel) => channel.id))
  const chosen = formData
    .getAll('channel')
    .map(String)
    .filter((id) => known.has(id))
  await saveSummarySettings(db, org.id, {
    enabled: formData.get('enabled') === 'on',
    hour,
    channelIds: chosen.length > 0 ? chosen : null,
  })
  await audit(
    'set_daily_summary',
    {},
    {
      enabled: formData.get('enabled') === 'on',
      hour,
      channels: chosen.length > 0 ? chosen : 'all',
    },
  )
  revalidatePath('/settings/alerts')
  return { done: true }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * "I'm on it": the person takes the open emergencies the form lists. Any member
 * can (not a viewer), whoever is on call. Everyone's strip then shows who took them and since
 * when.
 */
export async function onItAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireOperator()
  const ids = formData
    .getAll('incident')
    .map(String)
    .filter((id) => UUID.test(id))
  if (ids.length === 0) return { error: t('checkFields') }
  const { db } = services()
  const mine = await visibleIncidents(db, org.id, ids)
  const taken = await acknowledgeIncidents(db, org.id, mine, user.id, new Date())
  if (taken.length > 0) await tellLive(org.id, 'incidents')
  await auditIncidents('take_emergencies', taken)
  return { done: true }
}
