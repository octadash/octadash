'use server'

import {
  type DropRule,
  getSource,
  listOrgSources,
  MAX_DROP_RULES,
  MAX_RATE_LIMIT,
  setItemQuota,
  setSourceRateLimit,
  setSourceRules,
} from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireManager, requireTwoStepDone } from '@/server/session'

/** Empty: none. Otherwise a whole number, spaces and separators ignored. */
function wholeNumber(value: FormDataEntryValue | null): number | null | 'bad' {
  const text = String(value ?? '').replace(/[\s.,_]/g, '')
  if (!text) return null
  return /^\d+$/.test(text) ? Number(text) : 'bad'
}

/** Owners: the items a month the organization takes; empty for no quota. */
export async function setItemQuotaAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireTwoStepDone()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const quota = wholeNumber(formData.get('quota'))
  if (quota === 'bad' || quota === 0 || (quota !== null && !Number.isSafeInteger(quota))) {
    return { error: t('quota') }
  }
  await setItemQuota(services().db, org.id, quota)
  await audit('set_item_quota', { id: org.id, name: org.name }, { quota })
  revalidatePath('/settings/usage')
  return { done: true }
}

/** Owners and admins: one source's rate; empty goes back to the install's default. */
export async function setSourceRateLimitAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireManager()
  const { db } = services()
  const source = await getSource(db, org.id, String(formData.get('source') ?? ''))
  if (!source) return { error: t('source') }
  const limit = wholeNumber(formData.get('limit'))
  if (limit === 'bad' || (limit !== null && limit > MAX_RATE_LIMIT)) return { error: t('rate') }
  await setSourceRateLimit(db, org.id, source.id, limit)
  await audit(
    'set_source_rate_limit',
    { id: source.id, name: source.name, projectId: source.project_id },
    { limit },
  )
  revalidatePath('/settings/usage')
  return { done: true }
}

/** Owners and admins: a source's sampling (percent kept), drop and mask rules, sent as JSON. */
export async function setSourceRulesAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireManager()
  const { db } = services()
  const source = await getSource(db, org.id, String(formData.get('source') ?? ''))
  if (!source) return { error: t('source') }
  const percent = (name: string) => {
    const text = String(formData.get(name) ?? '').trim()
    if (!text) return undefined
    const value = Number(text.replace(',', '.'))
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : Number.NaN
  }
  const logs = percent('logSample')
  const spans = percent('spanSample')
  if (Number.isNaN(logs) || Number.isNaN(spans)) return { error: t('percent') }
  let drop: unknown = []
  let mask: unknown = []
  try {
    drop = JSON.parse(String(formData.get('drop') ?? '[]'))
    mask = JSON.parse(String(formData.get('mask') ?? '[]'))
  } catch {
    return { error: t('rules') }
  }
  await setSourceRules(db, org.id, source.id, {
    logSample: logs === undefined || logs === 100 ? undefined : logs / 100,
    spanSample: spans === undefined || spans === 100 ? undefined : spans / 100,
    drop,
    mask,
  })
  await audit(
    'set_source_rules',
    { id: source.id, name: source.name, projectId: source.project_id },
    { logSample: logs, spanSample: spans, drop, mask },
  )
  revalidatePath('/settings/usage')
  return { done: true }
}

/**
 * Owners and admins, from Logs › Patterns: the lines of one pattern stop
 * being stored for the sources that sent them. Each source gets a drop rule
 * on the pattern (counted like every drop), kept with its other rules.
 */
export async function dropLogPatternAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ingestLimits.errors')
  const { org } = await requireManager()
  const { db } = services()
  const pattern = String(formData.get('pattern') ?? '')
  if (!/^[0-9a-f]{12}$/.test(pattern)) return { error: t('rules') }
  const wanted = new Set(formData.getAll('source').map(String))
  const sources = (await listOrgSources(db, org.id)).filter((s) => wanted.has(s.id))
  if (sources.length === 0) return { error: t('source') }
  const rule: DropRule = { kind: 'logs', field: 'pattern', op: 'equals', value: pattern }
  for (const source of sources) {
    const drop = source.ingest_rules.drop ?? []
    if (drop.some((r) => r.kind === 'logs' && r.field === 'pattern' && r.value === pattern))
      continue
    if (drop.length >= MAX_DROP_RULES) return { error: t('tooManyRules', { name: source.name }) }
    await setSourceRules(db, org.id, source.id, { ...source.ingest_rules, drop: [...drop, rule] })
    await audit(
      'set_source_rules',
      { id: source.id, name: source.name, projectId: source.project_id },
      { dropPattern: pattern, example: String(formData.get('example') ?? '').slice(0, 200) },
    )
  }
  revalidatePath('/settings/usage')
  return { done: true }
}
