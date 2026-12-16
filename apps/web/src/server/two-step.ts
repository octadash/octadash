import { getRequireTwoFactor } from '@octadash/db'
import { services } from './context'

/**
 * How each person signs in, for "Require two-step sign-in": a code from an
 * authenticator app, a passkey (the device's lock is the second step), or only
 * Google or GitHub (no password here, and those accounts carry their own
 * second step). Any of the three meets the requirement.
 */
export interface SignInStrength {
  twoFactor: boolean
  passkey: boolean
  /** No password on this Octadash: signs in only with Google or GitHub. */
  socialOnly: boolean
}

export const isStrong = (s: SignInStrength) => s.twoFactor || s.passkey || s.socialOnly

/** The sign-in strength of each user id. Users missing from the result have none. */
export async function signInStrength(userIds: string[]): Promise<Map<string, SignInStrength>> {
  if (userIds.length === 0) return new Map()
  // auth_user, auth_passkey and auth_account belong to Better Auth and are not in the Kysely schema.
  const { rows } = await services().pool.query<{
    id: string
    two_factor: boolean | null
    passkeys: string
    passwords: string
  }>(
    `select u.id,
            u."twoFactorEnabled" as two_factor,
            (select count(*) from auth_passkey p where p."userId" = u.id) as passkeys,
            (select count(*) from auth_account a
              where a."userId" = u.id and a."providerId" = 'credential') as passwords
       from auth_user u
      where u.id::text = any($1::text[])`,
    [userIds],
  )
  return new Map(
    rows.map((r) => [
      r.id,
      {
        twoFactor: r.two_factor === true,
        passkey: Number(r.passkeys) > 0,
        socialOnly: Number(r.passwords) === 0,
      },
    ]),
  )
}

/** Whether this person must turn on two-step sign-in before using the organization. */
export async function mustTurnOnTwoStep(orgId: string, userId: string): Promise<boolean> {
  if (!(await getRequireTwoFactor(services().db, orgId))) return false
  const strength = (await signInStrength([userId])).get(userId)
  return !strength || !isStrong(strength)
}
