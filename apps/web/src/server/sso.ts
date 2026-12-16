import {
  deleteSsoProvider,
  providerIdFor,
  SsoError,
  type SsoRole,
  saveSsoProvider,
  ssoCallbackUrl,
  ssoProviderOf,
  trustedOriginsFromEnv,
  verifySsoDomains,
} from '@octadash/auth'
import { services } from './context'

/**
 * Single sign-on for the panel, the MCP and the API: the same checks behind
 * every door. The rules live in @octadash/auth (sso.ts).
 */

const trusted = () => trustedOriginsFromEnv(services().env.OCTADASH_SSO_TRUSTED_ORIGINS)

/** The organization's provider with what the panel shows next to it. */
export async function loadSso(org: { id: string; slug: string }) {
  const { pool, env } = services()
  const provider = await ssoProviderOf(pool, org.id)
  const providerId = provider?.providerId ?? providerIdFor(org.slug)
  return { provider, callbackUrl: ssoCallbackUrl(env.OCTADASH_URL, providerId) }
}

export function saveSso(input: {
  org: { id: string; slug: string }
  userId: string
  issuer: string
  clientId: string
  clientSecret?: string
  domains: string
  defaultRole: SsoRole
}) {
  return saveSsoProvider(services().pool, {
    orgId: input.org.id,
    orgSlug: input.org.slug,
    userId: input.userId,
    issuer: input.issuer,
    clientId: input.clientId,
    ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
    domains: input.domains,
    defaultRole: input.defaultRole,
    trusted: trusted(),
  })
}

export const verifySso = (orgId: string) => verifySsoDomains(services().pool, orgId)
export const deleteSso = (orgId: string) => deleteSsoProvider(services().pool, orgId)

export { SsoError }
