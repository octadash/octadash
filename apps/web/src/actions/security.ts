'use server'

import { promises as dnsPromises } from 'node:dns'
import {
  confirmDomainByOwner,
  listProjectDomains,
  recordDomainProofCheck,
  removeDomainProof,
  setFindingAccepted,
  setLoginFailedEvent,
  setSubdomains,
  startDomainProof,
} from '@octadash/db'
import { lookForProof } from '@octadash/uptime/domain-proof'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireManager } from '@/server/session'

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

/**
 * Proving a domain: `start` gives its TXT record, `check` looks for it now,
 * `confirm` is the owner's word (installs without open sign-up only),
 * `remove` forgets the proof.
 */
export async function domainProofAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security')
  const { org, user } = await requireManager()
  const { db, env } = services()
  const domain = String(formData.get('domain') ?? '')
    .trim()
    .toLowerCase()
  const step = String(formData.get('step') ?? '')
  const domains = await listProjectDomains(db, org.id, null)
  if (!domains.includes(domain)) return { error: t('domains.unknown') }
  const at = new Date()
  let result: FormState = { done: true }
  if (step === 'start') {
    await startDomainProof(db, org.id, domain)
  } else if (step === 'check') {
    const proof = await startDomainProof(db, org.id, domain)
    const found = await lookForProof(dnsPromises, domain, proof.record.value)
    await recordDomainProofCheck(db, org.id, domain, found, at)
    result = {
      notice:
        found === true
          ? { ok: true, text: t('domains.found') }
          : { ok: false, text: t(found === false ? 'domains.notFound' : 'domains.dnsFailed') },
    }
  } else if (step === 'confirm') {
    if (env.OCTADASH_OPEN_SIGNUP || !isOwner(org.role)) return { error: t('domains.ownerOnly') }
    await confirmDomainByOwner(db, org.id, domain, user.id, at)
  } else if (step === 'remove') {
    await removeDomainProof(db, org.id, domain)
  } else {
    return { error: t('domains.unknown') }
  }
  const path = String(formData.get('path') ?? '')
  if (/^\/(all|p\/[^/]+|g\/[^/]+)\/security$/.test(path)) revalidatePath(path)
  return result
}

/**
 * The event a product sends when a login fails, for Security's "Failed
 * logins" and its signal: picked from the names seen, typed, or taken away
 * (`clear`). The page that sent it is shown again.
 */
export async function setLoginEventAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security')
  const { org } = await requireManager()
  const { db } = services()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await db
    .selectFrom('project')
    .select(['id', 'name'])
    .where('org_id', '=', org.id)
    .where('id', '=', projectId)
    .executeTakeFirst()
  if (!project) return { error: t('logins.notFound') }
  const typed = String(formData.get('new') ?? '').trim()
  const event =
    formData.get('clear') === '1' ? null : typed || String(formData.get('event') ?? '').trim()
  if (event !== null && !/^[^\s].{0,199}$/.test(event)) return { error: t('logins.pick') }
  await setLoginFailedEvent(db, org.id, project.id, event)
  await audit(
    'set_login_event',
    { id: project.id, name: project.name, projectId: project.id },
    { event },
  )
  const path = String(formData.get('path') ?? '')
  if (/^\/(all|p\/[^/]+|g\/[^/]+)\/security$/.test(path)) revalidatePath(path)
  return { done: true }
}
