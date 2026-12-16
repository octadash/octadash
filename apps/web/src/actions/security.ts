'use server'

import { setFindingAccepted, setSubdomains } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireManager } from '@/server/session'

/**
 * Accepts the risk of a finding, with the reason, or takes it back
 * (`accepted` "false"). The page that sent it is shown again.
 */
export async function setFindingAcceptedAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('security')
  const { org, user } = await requireManager()
  const id = String(formData.get('findingId') ?? '')
  const accepted = formData.get('accepted') !== 'false'
  const reason = String(formData.get('reason') ?? '').trim()
  if (accepted && (!reason || reason.length > 1000)) return { error: t('accept.reasonNeeded') }
  const changed = await setFindingAccepted(services().db, org.id, id, {
    accepted,
    reason,
    userId: user.id,
  })
  if (!changed) return { error: t('accept.notFound') }
  await audit('accept_finding', { id }, { accepted, reason })
  const path = String(formData.get('path') ?? '')
  if (/^\/(all|p\/[^/]+|g\/[^/]+)\/security$/.test(path)) revalidatePath(path)
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * Assigns the chosen subdomains to a product, sets them aside (`ignore`) or
 * puts them back as not assigned (`none`). The page that sent it is shown again.
 */
export async function setSubdomainsAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security')
  const { org } = await requireManager()
  const ids = formData.getAll('ids').map(String)
  const target = String(formData.get('target') ?? '')
  if (ids.length === 0 || !target) return { error: t('subdomains.pickBoth') }
  try {
    await setSubdomains(
      services().db,
      org.id,
      ids,
      target === 'ignore'
        ? { ignored: true }
        : target === 'none'
          ? { unassigned: true }
          : { projectId: target },
    )
  } catch {
    return { error: t('subdomains.pickBoth') }
  }
  await audit('set_subdomains', {}, { subdomains: ids.length, target })
  const path = String(formData.get('path') ?? '')
  if (/^\/(all|p\/[^/]+|g\/[^/]+)\/security$/.test(path)) revalidatePath(path)
  return { done: true }
}
