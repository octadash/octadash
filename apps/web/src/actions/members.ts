'use server'

import { countOwners, seesEverything, setMemberAccess } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { accessFrom } from '@/server/access-form'
import { audit } from '@/server/audit-panel'
import { services } from '@/server/context'
import { isOwner, requireManager } from '@/server/session'
import { errorMessage } from './errors'

const ROLES = ['owner', 'admin', 'member', 'viewer'] as const

/**
 * Which products a member or a viewer sees: every product, or only some
 * products and groups. Owners and admins always see every product.
 */
export async function setAccessAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const member = await memberOf(org.id, String(formData.get('memberId') ?? ''))
  if (!member) return { error: t('notFound') }
  if (seesEverything(member.role)) return { error: t('accessEveryProduct') }
  const access = await accessFrom(org.id, formData)
  if (access === 'pickProducts' || access === 'pickAreas') return { error: t(access) }
  await setMemberAccess(services().db, org.id, member.userId, access)
  await audit(
    'set_member_access',
    { id: member.userId, name: member.name || member.email },
    { access },
  )
  revalidatePath('/', 'layout')
  return { done: true }
}

async function memberOf(orgId: string, memberId: string) {
  return services()
    .db.selectFrom('auth_member')
    .leftJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .select([
      'auth_member.id',
      'auth_member.role',
      'auth_member.userId',
      'auth_user.name',
      'auth_user.email',
    ])
    .where('auth_member.organizationId', '=', orgId)
    .where('auth_member.id', '=', memberId)
    .executeTakeFirst()
}

/**
 * Changes someone's role. Only owners give or take the owner role, and the
 * organization always keeps at least one owner.
 */
export async function changeRoleAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org } = await requireManager()
  const parsed = z
    .object({ memberId: z.string().min(1), role: z.enum(ROLES) })
    .safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const { db, auth } = services()
  const member = await memberOf(org.id, parsed.data.memberId)
  if (!member) return { error: t('notFound') }
  const wasOwner = isOwner(member.role)
  if ((wasOwner || parsed.data.role === 'owner') && !isOwner(org.role)) {
    return { error: t('ownersOnly') }
  }
  if (wasOwner && parsed.data.role !== 'owner' && (await countOwners(db, org.id)) <= 1) {
    return { error: t('lastOwner') }
  }
  try {
    await auth.api.updateMemberRole({
      body: { memberId: member.id, role: parsed.data.role, organizationId: org.id },
      headers: await headers(),
    })
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  await audit(
    'change_role',
    { id: member.userId, name: member.name || member.email },
    { from: member.role, to: parsed.data.role },
  )
  revalidatePath('/settings/members')
  return { done: true }
}

/** Takes someone out of the organization. Owners only remove owners; never the last one. */
export async function removeMemberAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const { org, user } = await requireManager()
  const { db, auth } = services()
  const member = await memberOf(org.id, String(formData.get('memberId') ?? ''))
  if (!member) return { error: t('notFound') }
  if (member.userId === user.id) return { error: t('notYourself') }
  if (isOwner(member.role)) {
    if (!isOwner(org.role)) return { error: t('ownersOnly') }
    if ((await countOwners(db, org.id)) <= 1) return { error: t('lastOwner') }
  }
  try {
    await auth.api.removeMember({
      body: { memberIdOrEmail: member.id, organizationId: org.id },
      headers: await headers(),
    })
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  await setMemberAccess(db, org.id, member.userId, null)
  await db
    .deleteFrom('member_seen')
    .where('org_id', '=', org.id)
    .where('user_id', '=', member.userId)
    .execute()
  await audit(
    'remove_member',
    { id: member.userId, name: member.name || member.email },
    { role: member.role },
  )
  revalidatePath('/settings/members')
  return { done: true }
}
