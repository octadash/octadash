'use server'

import { SSO_ROLES, type SsoRole } from '@octadash/auth'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { safeNext } from '@/server/safe-next'
import { canManage, requireOrg } from '@/server/session'
import { deleteSso, SsoError, saveSso, verifySso } from '@/server/sso'

/** Owners and admins set up single sign-on, as they manage members. */
async function requireSsoManager() {
  const context = await requireOrg()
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
