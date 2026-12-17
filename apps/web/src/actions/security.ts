'use server'

import { promises as dnsPromises } from 'node:dns'
import { encryptSecret } from '@octadash/core'
import {
  addCodeHost,
  confirmDomainByOwner,
  listProjectDomains,
  recordDomainProofCheck,
  removeCodeHost,
  removeDomainProof,
  setCodeRepos,
  setFindingAccepted,
  setLoginFailedEvent,
  setSubdomains,
  startDomainProof,
  syncCodeRepos,
} from '@octadash/db'
import {
  CodeHostError,
  type CodeHostKind,
  codeHostClient,
  isCodeHostKind,
} from '@octadash/integrations'
import { lookForProof } from '@octadash/uptime/domain-proof'
import { assertPublicUrl } from '@octadash/uptime/net'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { CODE_HOST_NAMES } from '@/lib/code-hosts'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireManager } from '@/server/session'

const SECURITY_PATH = /^\/(all|p\/[^/]+|g\/[^/]+)\/security$/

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
 * Sets an SEO finding aside, with the reason (an app behind a login is not
 * meant to be found), or takes it back (`accepted` "false").
 */
export async function setSeoFindingAcceptedAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const t = await getTranslations('seo')
  const { org, user } = await requireManager()
  const id = String(formData.get('findingId') ?? '')
  const accepted = formData.get('accepted') !== 'false'
  const reason = String(formData.get('reason') ?? '').trim()
  if (accepted && (!reason || reason.length > 1000)) return { error: t('aside.reasonNeeded') }
  const changed = await setFindingAccepted(
    services().db,
    org.id,
    id,
    { accepted, reason, userId: user.id },
    'seo',
  )
  if (!changed) return { error: t('aside.notFound') }
  await audit('set_seo_finding_aside', { id }, { accepted, reason })
  const path = String(formData.get('path') ?? '')
  if (/^\/(all|p\/[^/]+|g\/[^/]+)\/seo$/.test(path)) revalidatePath(path)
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
  await audit('prove_domain', { name: domain }, { step })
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

/**
 * "Connect a code host" in Security › Repositories (GitHub, GitLab or
 * Bitbucket): checks the read-only token, keeps it encrypted and lists the
 * repositories it reaches, not assigned. A self-managed GitLab gives its
 * address, which must be public unless private addresses are allowed.
 */
export async function addCodeHostAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security.repos')
  const { org, user } = await requireManager()
  const kindValue = String(formData.get('kind') ?? 'github')
  const kind: CodeHostKind = isCodeHostKind(kindValue) ? kindValue : 'github'
  const token = String(formData.get('token') ?? '').trim()
  if (token.length < 20 || /\s/.test(token)) return { error: t('badToken') }
  const { db, env } = services()
  let baseUrl: string | null = null
  const address = String(formData.get('baseUrl') ?? '').trim()
  if (kind === 'gitlab' && address) {
    try {
      const url = new URL(address)
      if (url.protocol !== 'https:' && !env.OCTADASH_UPTIME_ALLOW_PRIVATE) throw new Error('http')
      await assertPublicUrl(url, env.OCTADASH_UPTIME_ALLOW_PRIVATE)
      baseUrl = url.origin + url.pathname.replace(/\/+$/, '')
      if (baseUrl === 'https://gitlab.com') baseUrl = null
    } catch {
      return { error: t('badAddress') }
    }
  }
  const client = codeHostClient()
  const auth = { kind, token, baseUrl }
  let login: string
  let repos: Awaited<ReturnType<typeof client.repos>>
  try {
    login = await client.whoAmI(auth)
    repos = await client.repos(auth)
  } catch (err) {
    return {
      error:
        err instanceof CodeHostError
          ? err.message
          : t('unreachable', { host: CODE_HOST_NAMES[kind] }),
    }
  }
  const id = await addCodeHost(db, {
    orgId: org.id,
    kind,
    name: login,
    baseUrl,
    secret: encryptSecret(token, env.OCTADASH_SECRET),
    keyHint: token.slice(-4),
    createdBy: user.id,
  })
  await syncCodeRepos(db, { id, orgId: org.id }, repos, new Date())
  await audit(
    'add_code_host',
    { id, name: `${CODE_HOST_NAMES[kind]} · ${login}` },
    { kind, repositories: repos.length },
  )
  const path = String(formData.get('path') ?? '')
  if (SECURITY_PATH.test(path)) revalidatePath(path)
  return { done: true }
}

/** Removes a code host, its token and its repositories. */
export async function removeCodeHostAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security.repos')
  const { org } = await requireManager()
  const id = String(formData.get('id') ?? '')
  if (!(await removeCodeHost(services().db, org.id, id))) return { error: t('notFound') }
  await audit('remove_code_host', { id }, {})
  const path = String(formData.get('path') ?? '')
  if (SECURITY_PATH.test(path)) revalidatePath(path)
  return { done: true }
}

/** Gives the ticked repositories to a product, sets them aside or puts them back. */
export async function setCodeReposAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('security')
  const { org } = await requireManager()
  const ids = formData.getAll('ids').map(String)
  const target = String(formData.get('target') ?? '')
  if (ids.length === 0 || !target) return { error: t('subdomains.pickBoth') }
  try {
    await setCodeRepos(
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
  await audit('set_repositories', {}, { repositories: ids.length, target })
  const path = String(formData.get('path') ?? '')
  if (SECURITY_PATH.test(path)) revalidatePath(path)
  return { done: true }
}
