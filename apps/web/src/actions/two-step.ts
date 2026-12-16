'use server'

import { setRequireTwoFactor } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { getTranslations } from 'next-intl/server'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireWholeOrg } from '@/server/session'
import { isStrong, signInStrength } from '@/server/two-step'

/**
 * "Require two-step sign-in": owners only. Turning it on needs the owner's own
 * sign-in to meet it first, so nobody locks themselves out by accident.
 */
export async function requireTwoStepAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireWholeOrg()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const required = formData.get('required') === 'on'
  if (required) {
    const mine = (await signInStrength([user.id])).get(user.id)
    if (!mine || !isStrong(mine)) return { error: t('twoStepYouFirst') }
  }
  await setRequireTwoFactor(services().db, org.id, required)
  await audit('require_two_factor', { id: org.id, name: org.name }, { required })
  revalidatePath('/', 'layout')
  return { done: true }
}

/**
 * "Reset two-step sign-in" for someone who lost their phone or passkey:
 * removes their authenticator app and passkeys, so they sign in with the
 * password and set them up again. Owners only, never on themselves, and only
 * for a person whose every organization this owner also owns, since the reset
 * touches their account everywhere.
 */
export async function resetTwoStepAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireWholeOrg()
  if (!isOwner(org.role)) return { error: t('ownersOnly') }
  const memberId = String(formData.get('memberId') ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return { error: t('notFound') }
  const { db, pool } = services()
  const member = await db
    .selectFrom('auth_member')
    .leftJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .select(['auth_member.userId', 'auth_user.name', 'auth_user.email'])
    .where('auth_member.organizationId', '=', org.id)
    .where('auth_member.id', '=', memberId)
    .executeTakeFirst()
  if (!member) return { error: t('notFound') }
  if (member.userId === user.id) return { error: t('notYourself') }
  const theirs = await db
    .selectFrom('auth_member')
    .select('organizationId')
    .where('userId', '=', member.userId)
    .execute()
  const mine = await db
    .selectFrom('auth_member')
    .select(['organizationId', 'role'])
    .where('userId', '=', user.id)
    .execute()
  const owned = new Set(mine.filter((m) => isOwner(m.role)).map((m) => m.organizationId))
  if (theirs.some((m) => !owned.has(m.organizationId))) return { error: t('twoStepOtherOrgs') }
  // Better Auth's tables are not in the Kysely schema.
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query('delete from auth_two_factor where "userId" = $1', [member.userId])
    await client.query('delete from auth_passkey where "userId" = $1', [member.userId])
    await client.query('update auth_user set "twoFactorEnabled" = false where id = $1', [
      member.userId,
    ])
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
  await audit('reset_two_factor', {
    id: member.userId,
    name: member.name || member.email || member.userId,
  })
  revalidatePath('/settings/members')
  return { done: true }
}
