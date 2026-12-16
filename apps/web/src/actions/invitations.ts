'use server'

import { recordAudit } from '@octadash/db'
import { claimInvitationAccess, setInvitationAccess } from '@octadash/db'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { z } from 'zod'
import type { FormState } from '@/components/action-form'
import { audit } from '@/server/audit-panel'
import { accessFrom } from '@/server/access-form'
import { services } from '@/server/context'
import { emailInvitation } from '@/server/invitations'
import { getViewer, requireManager } from '@/server/session'
import { errorMessage } from './errors'

const inviteSchema = z.object({ email: z.email(), role: z.enum(['member', 'viewer', 'admin']) })

/**
 * Invites someone. The link goes out by email when the organization has an
 * email channel; either way it can be copied from the list.
 */
export async function inviteAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const tm = await getTranslations('members')
  const { org, user } = await requireManager()
  const parsed = inviteSchema.safeParse({
    email: String(formData.get('email') ?? '')
      .trim()
      .toLowerCase(),
    role: formData.get('role'),
  })
  if (!parsed.success) return { error: t('checkFields') }
  const access = parsed.data.role === 'admin' ? null : await accessFrom(org.id, formData)
  if (access === undefined) return { error: t('pickProducts') }
  let invitation: { id: string; expiresAt: Date }
  try {
    invitation = await services().auth.api.createInvitation({
      body: { ...parsed.data, organizationId: org.id },
      headers: await headers(),
    })
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  await setInvitationAccess(services().db, org.id, invitation.id, access)
  await audit(
    'invite_member',
    { id: invitation.id, name: parsed.data.email },
    { role: parsed.data.role },
  )
  const emailed = await emailInvitation({
    orgId: org.id,
    orgName: org.name,
    inviterName: user.name,
    invitationId: invitation.id,
    email: parsed.data.email,
    expiresAt: new Date(invitation.expiresAt),
  })
  revalidatePath('/settings/members')
  if (!emailed) return { done: true, notice: { ok: true, text: tm('invitedCopy') } }
  if (emailed.sent) {
    return {
      done: true,
      notice: { ok: true, text: tm('invitedSent', { email: parsed.data.email }) },
    }
  }
  return {
    done: true,
    notice: { ok: false, text: tm('invitedFailed', { error: emailed.error }) },
  }
}

export async function cancelInvitationAction(formData: FormData) {
  const { org } = await requireManager()
  const invitationId = String(formData.get('invitationId') ?? '')
  const invitation = await services()
    .db.selectFrom('auth_invitation')
    .select(['email'])
    .where('id', '=', invitationId)
    .where('organizationId', '=', org.id)
    .executeTakeFirst()
  await services().auth.api.cancelInvitation({
    body: { invitationId },
    headers: await headers(),
  })
  if (invitation) await audit('cancel_invitation', { id: invitationId, name: invitation.email })
  revalidatePath('/settings/members')
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The role an invitation gives; anything unexpected joins as a member. */
function roleOfInvitation(role: string | null): 'admin' | 'member' | 'viewer' {
  return role === 'admin' || role === 'viewer' ? role : 'member'
}

const joinSchema = z.object({
  invitationId: z.string().min(1),
  name: z.string().trim().min(1),
  password: z.string().min(10),
})

/**
 * An invited person creates their account and joins in the same step, landing
 * on the Overview of that organization. If joining fails, the invite page
 * still offers to accept.
 */
export async function signUpInvitedAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const parsed = joinSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: t('checkFields') }
  const { db } = services()
  const invitation = await db
    .selectFrom('auth_invitation')
    .select(['email', 'organizationId', 'role'])
    .where('id', '=', parsed.data.invitationId)
    .where('status', '=', 'pending')
    .where('expiresAt', '>', new Date())
    .executeTakeFirst()
  if (!invitation) return { error: t('invitationInvalid') }
  const { auth } = services()
  let userId: string
  try {
    const { user } = await auth.api.signUpEmail({
      body: { name: parsed.data.name, email: invitation.email, password: parsed.data.password },
      headers: await headers(),
    })
    userId = user.id
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  try {
    // The limit first, so the person never sees every product by mistake.
    await claimInvitationAccess(db, invitation.organizationId, parsed.data.invitationId, userId)
    await auth.api.addMember({
      body: {
        userId,
        organizationId: invitation.organizationId,
        role: roleOfInvitation(invitation.role),
      },
    })
    await db
      .updateTable('auth_invitation')
      .set({ status: 'accepted' })
      .where('id', '=', parsed.data.invitationId)
      .execute()
    await recordAudit(db, {
      orgId: invitation.organizationId,
      actorId: userId,
      actorName: parsed.data.name,
      via: 'panel',
      action: 'join_organization',
      targetId: userId,
      targetName: invitation.email,
      detail: { role: invitation.role === 'admin' ? 'admin' : 'member' },
    }).catch(() => {})
  } catch {
    redirect(`/invite/${parsed.data.invitationId}`)
  }
  redirect('/all')
}

export async function acceptInvitationAction(_: FormState, formData: FormData): Promise<FormState> {
  const t = await getTranslations('errors')
  const invitationId = String(formData.get('invitationId') ?? '')
  if (!UUID.test(invitationId)) return { error: t('invitationInvalid') }
  const viewer = await getViewer()
  const { db } = services()
  const invitation = await db
    .selectFrom('auth_invitation')
    .select('organizationId')
    .where('id', '=', invitationId)
    .where('status', '=', 'pending')
    .executeTakeFirst()
  if (!viewer || !invitation) return { error: t('invitationInvalid') }
  try {
    // The limit first, so the person never sees every product by mistake.
    await claimInvitationAccess(db, invitation.organizationId, invitationId, viewer.user.id)
    const result = await services().auth.api.acceptInvitation({
      body: { invitationId },
      headers: await headers(),
    })
    if (result?.member) {
      const member = result.member
      const user = await services()
        .db.selectFrom('auth_user')
        .select(['name', 'email'])
        .where('id', '=', member.userId)
        .executeTakeFirst()
      await recordAudit(services().db, {
        orgId: member.organizationId,
        actorId: member.userId,
        actorName: user?.name || user?.email,
        via: 'panel',
        action: 'join_organization',
        targetId: member.userId,
        targetName: user?.email ?? null,
        detail: { role: member.role },
      }).catch(() => {})
      await services().auth.api.setActiveOrganization({
        body: { organizationId: result.member.organizationId },
        headers: await headers(),
      })
    }
  } catch (error) {
    return { error: errorMessage(error, t('generic')) }
  }
  redirect('/all')
}
