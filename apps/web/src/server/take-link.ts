import { readTakeLink, type TakeClaim } from '@octadash/core'
import { getRequireTwoFactor } from '@octadash/db'
import { canActOnEmergencies } from './chat-actions'
import { services } from './context'
import { getViewer } from './session'
import { mustTurnOnTwoStep } from './two-step'

/** Why a take link cannot act: shown on its page, in place of the button. */
export type TakeProblem =
  'expired' | 'notMember' | 'readOnly' | 'signIn' | 'otherPerson' | 'twoStep'

export type TakeCheck =
  | { claim: TakeClaim; member: { role: string; name: string } }
  | { problem: TakeProblem; claim?: TakeClaim }

/**
 * Whether an "I'm on it" link from an e-mail can act, and as whom: the person
 * it was written to, while still a member who may take emergencies. Where the
 * organization requires two-step sign-in, the link alone is not enough: that
 * person signs in first (their session passed the second step), so a mailbox
 * is never a way around it.
 */
export async function checkTakeLink(token: string, now: Date): Promise<TakeCheck> {
  const { db, env } = services()
  const claim = readTakeLink(env.OCTADASH_SECRET, token, now)
  if (!claim) return { problem: 'expired' }
  const member = await db
    .selectFrom('auth_member')
    .innerJoin('auth_user', 'auth_user.id', 'auth_member.userId')
    .select(['auth_member.role', 'auth_user.name', 'auth_user.email'])
    .where('auth_member.organizationId', '=', claim.org)
    .where('auth_member.userId', '=', claim.user)
    .executeTakeFirst()
  if (!member) return { problem: 'notMember', claim }
  if (!canActOnEmergencies(String(member.role))) return { problem: 'readOnly', claim }
  if (await getRequireTwoFactor(db, claim.org)) {
    const viewer = await getViewer()
    if (!viewer) return { problem: 'signIn', claim }
    if (viewer.user.id !== claim.user) return { problem: 'otherPerson', claim }
    if (await mustTurnOnTwoStep(claim.org, claim.user)) return { problem: 'twoStep', claim }
  }
  return {
    claim,
    member: {
      role: String(member.role),
      name: String(member.name ?? '').trim() || String(member.email ?? ''),
    },
  }
}
