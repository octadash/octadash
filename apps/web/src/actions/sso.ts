'use server'

import { SSO_ROLES, type SsoRole } from '@octadash/auth'
import { makeScimToken, type SsoGroupRule, stopScimToken } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { accessFrom } from '@/server/access-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { safeNext } from '@/server/safe-next'
import { canManage, requireTwoStepDone } from '@/server/session'
import {
  deleteSso,
  loadSso,
  loadSsoGroups,
  SsoError,
  saveGroups,
  saveSso,
  verifySso,
} from '@/server/sso'

/** Owners and admins set up single sign-on, as they manage members. */
async function requireSsoManager() {
  const context = await requireTwoStepDone()
  if (!canManage(context.org.role)) throw new Error('Only owners and admins manage single sign-on.')
  return context
}

/** An SsoError in the person's language; anything else is generic. */
async function ssoMessage(error: unknown): Promise<string> {
  const t = await getTranslations('sso.errors')
  if (error instanceof SsoError) return t(error.code, { detail: error.detail })
  return t('generic')
}

const common = {
  domains: z.string().trim().min(1),
  defaultRole: z.enum(SSO_ROLES),
}
const saveSchema = z.discriminatedUnion('protocol', [
  z.object({
    protocol: z.literal('oidc'),
    issuer: z.string().trim().min(1),
    clientId: z.string().trim().min(1),
    clientSecret: z.string().trim().optional(),
    ...common,
  }),
  z.object({
    protocol: z.literal('saml'),
    metadataUrl: z.string().trim().max(2000).optional(),
    metadataXml: z.string().trim().max(200_000).optional(),
    ...common,
  }),
])

/** Creates or changes the organization's provider. */
export async function saveSsoAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org, user } = await requireSsoManager()
  const t = await getTranslations('errors')
  const parsed = saveSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  try {
    await saveSso({
      org,
      userId: user.id,
      ...parsed.data,
      defaultRole: parsed.data.defaultRole as SsoRole,
    })
  } catch (error) {
    return { error: await ssoMessage(error) }
  }
  const data = parsed.data
  await audit(
    'set_sso',
    { name: data.protocol === 'oidc' ? data.issuer : (data.metadataUrl ?? 'SAML') },
    { protocol: data.protocol, domains: data.domains, default_role: data.defaultRole },
  )
  revalidatePath('/settings/sso')
  return { done: true }
}

/** Looks for the TXT record on each domain; the page then shows what was found. */
export async function verifySsoAction(_: FormState, __: FormData): Promise<FormState> {
  const { org } = await requireSsoManager()
  const t = await getTranslations('sso')
  try {
    const result = await verifySso(org.id)
    await audit('verify_sso_domains', {}, { verified: result.verified })
    revalidatePath('/settings/sso')
    const missing = result.domains.filter((d) => !d.found).map((d) => d.domain)
    return result.verified
      ? { notice: { ok: true, text: t('verifiedNow') } }
      : {
          notice: {
            ok: false,
            text: t('notFound', { domains: missing.join(', '), count: missing.length }),
          },
        }
  } catch (error) {
    return { error: await ssoMessage(error) }
  }
}

export async function deleteSsoAction(_: FormState, __: FormData): Promise<FormState> {
  const { org } = await requireSsoManager()
  await deleteSso(org.id)
  await audit('delete_sso')
  revalidatePath('/settings/sso')
  return { done: true }
}

const groupSettingsSchema = z.object({
  claim: z.string().trim().max(256),
  required: z.literal('on').optional(),
})

/** Which claim holds the groups, and whether being in a listed group is required. */
export async function saveSsoGroupSettingsAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireSsoManager()
  const t = await getTranslations('errors')
  const parsed = groupSettingsSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const { groups } = await loadSsoGroups(org.id)
  const saved = await saveGroups(org.id, {
    claim: parsed.data.claim,
    required: parsed.data.required === 'on',
    rules: groups.rules,
  })
  if (!saved) return { error: t('notFound') }
  await audit('set_sso_groups', {}, { claim: saved.claim, required: saved.required })
  revalidatePath('/settings/sso')
  return { done: true }
}

const ruleSchema = z.object({
  group: z.string().trim().min(1).max(256),
  /** The group this rule had before an edit (renaming it). */
  was: z.string().trim().max(256).optional(),
  role: z.enum(SSO_ROLES),
})

/** Adds or changes what one group gives: a role, and products and areas. */
export async function saveSsoGroupRuleAction(_: FormState, formData: FormData): Promise<FormState> {
  const { org } = await requireSsoManager()
  const t = await getTranslations('errors')
  const parsed = ruleSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const access = parsed.data.role === 'admin' ? null : await accessFrom(org.id, formData)
  if (access === 'pickProducts' || access === 'pickAreas') return { error: t(access) }
  const { groups } = await loadSsoGroups(org.id)
  const rule: SsoGroupRule = { group: parsed.data.group, role: parsed.data.role, access }
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const at = groups.rules.findIndex((r) => same(r.group, parsed.data.was || parsed.data.group))
  const others = groups.rules.filter((_, i) => i !== at)
  if (others.some((r) => same(r.group, rule.group))) return { error: t('ssoGroupTaken') }
  const rules =
    at >= 0 ? groups.rules.map((r, i) => (i === at ? rule : r)) : [...groups.rules, rule]
  const saved = await saveGroups(org.id, { claim: groups.claim, required: groups.required, rules })
  if (!saved) return { error: t('notFound') }
  await audit(
    'set_sso_groups',
    { name: rule.group },
    {
      role: rule.role,
      products:
        access === null || access.allProducts
          ? 'all'
          : access.projectIds.length + access.groupIds.length,
      areas: access?.areas ?? 'all',
    },
  )
  revalidatePath('/settings/sso')
  return { done: true }
}

/** Removes one group's rule: its people get the default role on their next sign-in. */
export async function deleteSsoGroupRuleAction(
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const { org } = await requireSsoManager()
  const group = String(formData.get('group') ?? '')
  const { groups } = await loadSsoGroups(org.id)
  const rules = groups.rules.filter((r) => r.group !== group)
  await saveGroups(org.id, { claim: groups.claim, required: groups.required, rules })
  await audit('set_sso_groups', { name: group }, { removed: group })
  revalidatePath('/settings/sso')
  return { done: true }
}

/**
 * A new SCIM token for the company's directory, shown once; it replaces the
 * old one. Only with single sign-on on: SCIM adds people of its domains.
 */
export async function makeScimTokenAction(): Promise<{ token: string } | { error: string }> {
  const { org, user } = await requireSsoManager()
  const t = await getTranslations('sso.scim')
  const { provider } = await loadSso(org)
  if (!provider?.verified) return { error: t('needsSso') }
  const { token } = await makeScimToken(services().db, org.id, user.id)
  await audit('make_scim_token')
  revalidatePath('/settings/sso')
  return { token }
}

/** Stops the SCIM token: the directory can't add or remove people until a new one. */
export async function stopScimTokenAction(_: FormState, __: FormData): Promise<FormState> {
  const { org } = await requireSsoManager()
  if (await stopScimToken(services().db, org.id)) await audit('stop_scim_token')
  revalidatePath('/settings/sso')
  return { done: true }
}

const signInSchema = z.object({ email: z.email() })

/**
 * "Sign in with SSO": finds the provider from the email's domain and sends
 * the browser there. A domain with no provider says so on the page.
 */
export async function ssoSignInAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('sso.signIn')
  const parsed = signInSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkEmail') }
  const next = safeNext(formData.get('next'))
  let url: string | undefined
  try {
    const result = await services().auth.api.signInSSO({
      body: {
        email: parsed.data.email,
        callbackURL: next,
        errorCallbackURL: `/sign-in/sso?next=${encodeURIComponent(next)}`,
      },
      headers: await headers(),
    })
    url = result.url
  } catch {
    return { error: t('noProvider') }
  }
  redirect(url ?? '/sign-in')
}
