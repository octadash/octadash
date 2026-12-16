import { passkey } from '@better-auth/passkey'
import { sso } from '@better-auth/sso'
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
import { attemptHooks } from './attempts'
import { scimPlugin } from './scim'
import { canSignUp } from './signup-policy'
import { emailInDomains, SSO_ROLES, type SsoRole } from './sso'
import { applyGroupGrant, groupsOfProvider, signInGrant } from './sso-groups'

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
  /** OCTADASH_SSO_TRUSTED_ORIGINS: identity providers on a private network. */
  ssoTrustedOrigins?: string[]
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
    // Wrong passwords and two-step codes lock that step for a while (attempts.ts).
    hooks: attemptHooks(config.pool),
    // Identity providers inside the install's network; public ones need nothing.
    ...(config.ssoTrustedOrigins?.length ? { trustedOrigins: config.ssoTrustedOrigins } : {}),
    // Octadash manages SSO providers itself (sso.ts), with the panel's and the
    // MCP's checks; the plugin only signs people in.
    disabledPaths: [
      '/sso/register',
      '/sso/update-provider',
      '/sso/delete-provider',
      '/sso/providers',
      '/sso/get-provider',
      '/sso/request-domain-verification',
      '/sso/verify-domain',
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user: { email: string }, context: { path?: string } | null) => {
            // Single sign-on creates accounts only through a provider whose
            // domains are proven, for addresses at those domains (resolveUser).
            // SCIM creates them only for the organization's proven domains (scim.ts).
            if (context?.path?.startsWith('/sso/') || context?.path?.startsWith('/scim/')) return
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
      // SCIM: the company's directory adds and removes people (scim.ts).
      scimPlugin(config.pool),
      // Single sign-on with OpenID Connect or SAML, one provider per organization.
      sso({
        schema: {
          ssoProvider: {
            modelName: 'auth_sso_provider',
            additionalFields: {
              /** The role of people who join by signing in through it. */
              defaultRole: {
                type: 'string',
                required: false,
                defaultValue: 'member',
                input: false,
              },
              /** What the domains' TXT record must hold (sso.ts). */
              domainToken: { type: 'string', required: false, input: false, returned: false },
              /** The claim or attribute holding the person's groups (sso-groups.ts). */
              groupsClaim: { type: 'string', required: false, input: false },
              /** People in no listed group can't sign in through it. */
              groupsRequired: {
                type: 'boolean',
                required: false,
                defaultValue: false,
                input: false,
              },
              /** What each group gives: role, products and areas (JSON). */
              groupRules: { type: 'string', required: false, input: false },
            },
          },
        },
        // Nobody signs in through a provider until its domains are proven.
        domainVerification: { enabled: true },
        // Registration goes through sso.ts, not the plugin's endpoint.
        providersLimit: 0,
        // SAML answers only to a sign-in Octadash started (no IdP-initiated
        // logins, the known attack path), each answered once, with times.
        saml: {
          enableInResponseToValidation: true,
          allowIdpInitiated: false,
          requireTimestamps: true,
        },
        organizationProvisioning: {
          defaultRole: 'member',
          getRole: async ({ provider, userInfo }) => {
            const groups = await groupsOfProvider(config.pool, provider.providerId)
            // Someone in a listed group joins with the role it gives.
            const grant =
              groups?.claim && groups.rules.length > 0 ? signInGrant(groups, userInfo) : null
            const role = grant?.role ?? groups?.defaultRole
            // Better Auth types the role as member or admin; Octadash adds viewer.
            return (SSO_ROLES.includes(role as SsoRole) ? role : 'member') as 'member' | 'admin'
          },
        },
        // With group rules, each sign-in brings the role and limit up to date
        // with the person's groups at the provider (never an owner's).
        provisionUserOnEveryLogin: true,
        provisionUser: async ({ user, userInfo, provider }) => {
          const groups = await groupsOfProvider(config.pool, provider.providerId)
          if (!groups?.claim || groups.rules.length === 0) return
          await applyGroupGrant(config.pool, {
            orgId: groups.orgId,
            userId: user.id,
            grant: signInGrant(groups, userInfo as Record<string, unknown>),
            defaultRole: groups.defaultRole,
          })
        },
        resolveUser: async (input, { database }) => {
          const provider = await database.findOne<{ domain: string }>({
            model: 'ssoProvider',
            where: [{ field: 'providerId', value: input.providerId }],
          })
          const email = input.providerUser.email.toLowerCase()
          // The provider speaks only for addresses at its own (proven) domains.
          if (!provider || !emailInDomains(email, provider.domain.split(','))) {
            return { action: 'reject', code: 'sso_email_outside_domain' }
          }
          // The organization can require a listed group to come in at all.
          const groups = await groupsOfProvider(config.pool, input.providerId)
          if (
            groups?.claim &&
            groups.required &&
            groups.rules.length > 0 &&
            !signInGrant(groups, input.providerUser as Record<string, unknown>)
          ) {
            return { action: 'reject', code: 'sso_not_in_group' }
          }
          const linked = await database.findOne<{ userId: string }>({
            model: 'account',
            where: [
              { field: 'providerId', value: input.providerId },
              { field: 'accountId', value: input.accountKey.accountId },
            ],
          })
          if (linked) return { action: 'continue' }
          const existing = await database.findOne<{ id: string; emailVerified: boolean }>({
            model: 'user',
            where: [{ field: 'email', value: email }],
          })
          if (!existing) return { action: 'continue' }
          // An account someone else could have opened for this address (open
          // sign-up, unconfirmed email) is not handed over. On a closed
          // install only the owner and invited people have accounts.
          if (
            !existing.emailVerified &&
            config.openSignup &&
            !(await addedByScim(config.pool, groups?.orgId, existing.id))
          ) {
            return { action: 'reject', code: 'sso_account_unconfirmed' }
          }
          return { action: 'link', userId: existing.id, profile: 'preserve' }
        },
      }),
    ],
  } satisfies BetterAuthOptions
}

/** True when the organization's SCIM directory made or linked this account. */
async function addedByScim(pool: pg.Pool, orgId: string | undefined, userId: string) {
  if (!orgId) return false
  const { rows } = await pool.query(
    `select 1 from auth_scim_user where "provisioningDomainId" = $1 and "userId" = $2 limit 1`,
    [orgId, userId],
  )
  return rows.length > 0
}

export function createAuth(config: AuthConfig) {
  return betterAuth(buildAuthOptions(config))
}

export type Auth = ReturnType<typeof createAuth>
