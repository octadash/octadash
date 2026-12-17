'use server'

import { needsSetup, type SocialProvider, socialFromEnv, socialProviders } from '@octadash/auth'
import { slugify } from '@octadash/core'
import { isCurrency, isTimeZone, saveOrganizationSettings } from '@octadash/db'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { isAppCode } from '@/lib/two-factor'
import { services } from '@/server/context'
import { safeNext } from '@/server/safe-next'
import { errorMessage, isTooManyAttempts } from './errors'

const setupSchema = z.object({
  name: z.string().trim().min(1),
  email: z.email(),
  password: z.string().min(10),
  orgName: z.string().trim().min(1),
  currency: z.string().refine(isCurrency),
  timeZone: z.string().refine(isTimeZone),
})

/** First run: creates the owner account and the first organization, with its currency and time zone. */
export async function setupAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { auth, pool, db } = services()
  if (!(await needsSetup(pool))) redirect('/sign-in')

  const parsed = setupSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const { name, email, password, orgName, currency, timeZone } = parsed.data

  try {
    const { user } = await auth.api.signUpEmail({
      body: { name, email, password },
      headers: await headers(),
    })
    const org = await auth.api.createOrganization({
      body: { name: orgName, slug: `${slugify(orgName)}-${user.id.slice(0, 6)}`, userId: user.id },
    })
    if (org) await saveOrganizationSettings(db, org.id, { currency, timeZone })
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  redirect('/products/new')
}

const signInSchema = z.object({ email: z.email(), password: z.string().min(1) })

export async function signInAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const parsed = signInSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const next = safeNext(formData.get('next'))
  let needsCode = false
  try {
    const result = await services().auth.api.signInEmail({
      body: parsed.data,
      headers: await headers(),
    })
    // Two-step sign-in on: no session yet, only a short-lived cookie that the
    // code from the app (or a backup code) turns into one.
    needsCode = 'twoFactorRedirect' in result && result.twoFactorRedirect === true
  } catch (error) {
    return { error: isTooManyAttempts(error) ? t('tooManyAttempts') : t('invalidCredentials') }
  }
  redirect(needsCode ? `/sign-in/code?next=${encodeURIComponent(next)}` : next)
}

const codeSchema = z.object({
  code: z
    .string()
    .trim()
    .transform((value) => value.replace(/\s+/g, ''))
    .pipe(z.string().min(6).max(32)),
  trust: z.literal('on').optional(),
})

/** Second step of sign-in: the code from the app or a backup code. */
export async function verifySignInCodeAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const parsed = codeSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('invalidCode') }
  const { code, trust } = parsed.data
  const body = { code, trustDevice: trust === 'on' }
  const { auth } = services()
  try {
    if (isAppCode(code)) await auth.api.verifyTOTP({ body, headers: await headers() })
    else await auth.api.verifyBackupCode({ body, headers: await headers() })
  } catch (error) {
    if (isTooManyAttempts(error)) return { error: t('tooManyAttempts') }
    // The sign-in step expired (10 minutes) or was used: start again.
    const message = errorMessage(error, '')
    if (/cookie|expired/i.test(message)) return { error: t('codeStepExpired') }
    return { error: t('invalidCode') }
  }
  redirect(safeNext(formData.get('next')))
}

/** "Continue with Google" or GitHub: only the providers this install has keys for. */
export async function socialSignInAction(formData: FormData) {
  const provider = String(formData.get('provider') ?? '')
  const { auth, env } = services()
  const offered = socialProviders(socialFromEnv(env))
  if (!offered.includes(provider as SocialProvider)) redirect('/sign-in')
  const next = safeNext(formData.get('next'))
  const result = await auth.api.signInSocial({
    body: {
      provider: provider as SocialProvider,
      callbackURL: next,
      errorCallbackURL: `/sign-in?error=social&next=${encodeURIComponent(next)}`,
    },
    headers: await headers(),
  })
  redirect(result.url ?? '/sign-in')
}

export async function signOutAction() {
  await services().auth.api.signOut({ headers: await headers() })
  redirect('/sign-in')
}

export async function switchOrgAction(formData: FormData) {
  const organizationId = String(formData.get('organizationId') ?? '')
  await services().auth.api.setActiveOrganization({
    body: { organizationId },
    headers: await headers(),
  })
  redirect('/all')
}
