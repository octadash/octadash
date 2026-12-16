'use server'

import { deleteAiSetting } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { getLocale, getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { beginExplanation, testAiKey, updateAiSettings } from '@/server/ai-explain'
import { audit, auditIncidents } from '@/server/audit-panel'
import { services } from '@/server/context'
import { tellLive } from '@/server/live'
import { requireManager, requireOperator, requireWholeOrg } from '@/server/session'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const text = (formData: FormData, name: string) => String(formData.get(name) ?? '').trim()

/** Owners and admins of the whole organization. */
async function requireAiManager() {
  const context = await requireManager()
  await requireWholeOrg()
  return context
}

/**
 * Settings › AI: the provider, the model and the key. The key is pasted here
 * only, kept encrypted and never shown again; left blank, the saved one stays.
 */
export async function saveAiSettingsAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ai.errors')
  const { org, user } = await requireAiManager()
  const enabled = formData.get('enabled') === 'on'
  const key = text(formData, 'key')
  const saved = await updateAiSettings(org.id, user.id, {
    provider: text(formData, 'provider'),
    model: text(formData, 'model'),
    key,
    enabled,
  })
  if (!saved.ok) return { error: t(saved.problem) }
  await audit(
    'save_ai_settings',
    { name: saved.provider },
    { model: saved.model, enabled, newKey: key !== '' },
  )
  revalidatePath('/settings/ai')
  return { done: true }
}

/** Removes the key: nothing more is sent to the provider. */
export async function deleteAiSettingsAction(
  _: FormState,
  _formData: FormData,
): Promise<FormState> {
  const { org } = await requireAiManager()
  await deleteAiSetting(services().db, org.id)
  await audit('delete_ai_settings')
  revalidatePath('/settings/ai')
  return { done: true }
}

/** One short question with the saved key, to see that the key and the model answer. */
export async function testAiSettingsAction(_: FormState, _formData: FormData): Promise<FormState> {
  const t = await getTranslations('ai')
  const { org } = await requireAiManager()
  const result = await testAiKey(org.id)
  if (!result.ok && result.reason === 'none') return { error: t('errors.needKey') }
  await audit(
    'test_ai_settings',
    { name: result.provider ?? null },
    { model: result.model, ok: result.ok, ...(result.ok ? {} : { reason: result.reason }) },
  )
  if (!result.ok) return { error: t(`failed.${result.reason}`) }
  return { done: true, notice: { ok: true, text: t('testOk', { model: result.model }) } }
}

/**
 * "Explain" on an emergency: gathers what Octadash saw around it and asks the
 * organization's own AI. The answer arrives on the page when it is ready.
 */
export async function explainEmergencyAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('ai.explain')
  const { org, user, access } = await requireOperator()
  const id = text(formData, 'incident')
  if (!UUID.test(id)) return { error: t('notFound') }
  const { result, run } = await beginExplanation(org.id, id, user.id, access, await getLocale())
  if (!result.ok)
    return { error: t(result.reason === 'running' ? 'alreadyRunning' : result.reason) }
  await auditIncidents('explain_emergency', [id])
  await tellLive(org.id, 'incidents')
  if (run) after(run)
  revalidatePath('/', 'layout')
  return { done: true }
}
