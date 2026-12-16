import { passkey } from '@better-auth/passkey'
import { APIError, type BetterAuthOptions, betterAuth } from 'better-auth'
import { createAccessControl } from 'better-auth/plugins/access'
import { organization } from 'better-auth/plugins/organization'
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access'
import { twoFactor } from 'better-auth/plugins/two-factor'
import type pg from 'pg'
import { canSignUp } from './signup-policy'

export interface AuthConfig {
  pool: pg.Pool
  /** OCTADASH_SECRET */
  secret: string
  /** OCTADASH_URL */
  baseURL: string
  /** OCTADASH_OPEN_SIGNUP: anyone can create an account (cloud). Off for self-hosting. */
  openSignup?: boolean
  /** OCTADASH_GOOGLE_CLIENT_ID and _SECRET, OCTADASH_GITHUB_CLIENT_ID and _SECRET. */
  social?: SocialConfig
}

export interface SocialClient {
  clientId: string
  clientSecret: string
}

export interface SocialConfig {
  google?: SocialClient
  github?: SocialClient
}

export type SocialProvider = keyof SocialConfig

/** The providers this install can sign in with, in the order the sign-in page shows them. */
export function socialProviders(social: SocialConfig | undefined): SocialProvider[] {
  return (['google', 'github'] as const).filter((provider) => social?.[provider])
}

/** Both values of a provider, or none: half a pair is ignored rather than a broken button. */
export function socialFromEnv(env: {
  OCTADASH_GOOGLE_CLIENT_ID?: string
  OCTADASH_GOOGLE_CLIENT_SECRET?: string
  OCTADASH_GITHUB_CLIENT_ID?: string
  OCTADASH_GITHUB_CLIENT_SECRET?: string
}): SocialConfig {
  const pair = (clientId?: string, clientSecret?: string) =>
    clientId && clientSecret ? { clientId, clientSecret } : undefined
  const google = pair(env.OCTADASH_GOOGLE_CLIENT_ID, env.OCTADASH_GOOGLE_CLIENT_SECRET)
  const github = pair(env.OCTADASH_GITHUB_CLIENT_ID, env.OCTADASH_GITHUB_CLIENT_SECRET)
  return { ...(google ? { google } : {}), ...(github ? { github } : {}) }
}

/** The organization roles: Better Auth's three plus `viewer`. */
const access = createAccessControl(defaultStatements)

/**
 * Accounts and organizations. Tables are prefixed with `auth_` so they stay apart
 * from Octadash's own tables; ids are UUIDs so `org_id` columns elsewhere are uuid.
 * Better Auth names its columns in camelCase ("createdAt"); Octadash tables use
 * snake_case.
 */
export function buildAuthOptions(config: AuthConfig) {
  return {
    appName: 'Octadash',
    database: config.pool,
    secret: config.secret,
    baseURL: config.baseURL,
    user: { modelName: 'auth_user' },
    session: { modelName: 'auth_session' },
    verification: { modelName: 'auth_verification' },
    emailAndPassword: { enabled: true, minPasswordLength: 10, autoSignIn: true },
    // Google and GitHub confirm the address, so signing in with one of them
    // reaches the account that already has that email. Who may create an
    // account is still decided below (owner, invited people, open sign-up).
    socialProviders: {
      ...(config.social?.google ? { google: config.social.google } : {}),
      ...(config.social?.github ? { github: config.social.github } : {}),
    },
    account: {
      modelName: 'auth_account',
      accountLinking: { enabled: true, trustedProviders: ['google', 'github'] },
    },
    advanced: { database: { generateId: 'uuid' } },
    telemetry: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          before: async (user: { email: string }) => {
            if (!(await canSignUp(config.pool, user.email, config.openSignup ?? false))) {
              throw new APIError('FORBIDDEN', {
                message: 'Sign-up is closed. Ask an owner of this Octadash for an invitation.',
              })
            }
          },
        },
      },
    },
    plugins: [
      // Two-step sign-in: a code from an authenticator app, or a backup code.
      twoFactor({
        issuer: 'Octadash',
        schema: { twoFactor: { modelName: 'auth_two_factor' } },
      }),
      // Passkeys: sign in with the device's lock (fingerprint, face, PIN) or a
      // security key. Tied to OCTADASH_URL's host, so they only work there.
      // The lock is required, so a passkey proves two things (the device and
      // the person) and skips the two-step code. Discoverable, so signing in
      // needs no email first.
      passkey({
        rpName: 'Octadash',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        schema: { passkey: { modelName: 'auth_passkey' } },
      }),
      organization({
        invitationExpiresIn: 7 * 24 * 60 * 60,
        // Better Auth only checks who may manage the organization itself. What
        // each role may do in Octadash (a viewer only reads, a member also
        // takes emergencies and resolves errors) is checked by the panel.
        ac: access,
        roles: {
          owner: access.newRole(ownerAc.statements),
          admin: access.newRole(adminAc.statements),
          member: access.newRole(memberAc.statements),
          viewer: access.newRole(memberAc.statements),
        },
        schema: {
          organization: { modelName: 'auth_organization' },
          member: { modelName: 'auth_member' },
          invitation: { modelName: 'auth_invitation' },
        },
      }),
    ],
  } satisfies BetterAuthOptions
}

export function createAuth(config: AuthConfig) {
  return betterAuth(buildAuthOptions(config))
}

export type Auth = ReturnType<typeof createAuth>
