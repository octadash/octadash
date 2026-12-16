'use server'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import QRCode from 'qrcode'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { totpSecret } from '@/lib/two-factor'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { isTooManyAttempts } from './errors'

/** What turning two-step sign-in on hands back: the app link as a QR code, and the backup codes. */
export type TwoFactorSetup =
  | { error?: string; setup?: undefined }
  | { error?: string; setup: { qr: string; secret?: string; backupCodes: string[] } }

const passwordSchema = z.object({ password: z.string().min(1) })

/**
 * First half of turning it on: checks the password and creates the secret.
 * Nothing changes at sign-in until a code from the app confirms it.
 */
export async function startTwoFactorAction(
  _: TwoFactorSetup,
  formData: FormData,
): Promise<TwoFactorSetup> {
  const t = await getTranslations('errors')
  await requireOrg()
  const parsed = passwordSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  try {
    const result = await services().auth.api.enableTwoFactor({
      body: { password: parsed.data.password },
      headers: await headers(),
    })
    if (!('totpURI' in result) || !result.totpURI) return { error: t('generic') }
    const qr = await QRCode.toDataURL(result.totpURI, { margin: 1, width: 192 })
    return {
      setup: { qr, secret: totpSecret(result.totpURI), backupCodes: result.backupCodes ?? [] },
    }
  } catch {
    return { error: t('wrongPassword') }
  }
}

const codeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
})

/** Second half: a code from the app proves it is set up, and two-step sign-in is on. */
export async function confirmTwoFactorAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  await requireOrg()
  const parsed = codeSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('invalidCode') }
  try {
    await services().auth.api.verifyTOTP({
      body: { code: parsed.data.code },
      headers: await headers(),
    })
  } catch (error) {
    return { error: isTooManyAttempts(error) ? t('tooManyAttempts') : t('invalidCode') }
  }
  await audit('enable_two_factor')
  // Turning it on replaces the session (Better Auth signs the old one out), so
  // the page is opened again with the new cookie instead of re-rendered with the old one.
  redirect('/settings/profile')
}

/** Turns it off; the password is asked again. */
export async function disableTwoFactorAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  await requireOrg()
  const parsed = passwordSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  try {
    await services().auth.api.disableTwoFactor({
      body: { password: parsed.data.password },
      headers: await headers(),
    })
  } catch {
    return { error: t('wrongPassword') }
  }
  await audit('disable_two_factor')
  redirect('/settings/profile')
}

export type BackupCodesState = { error?: string; codes?: string[] }

/** New backup codes; the old ones stop working. */
export async function newBackupCodesAction(
  _: BackupCodesState,
  formData: FormData,
): Promise<BackupCodesState> {
  const t = await getTranslations('errors')
  await requireOrg()
  const parsed = passwordSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  try {
    const result = await services().auth.api.generateBackupCodes({
      body: { password: parsed.data.password },
      headers: await headers(),
    })
    await audit('new_backup_codes')
    return { codes: result.backupCodes }
  } catch {
    return { error: t('wrongPassword') }
  }
}
