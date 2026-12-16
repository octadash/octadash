import {
  deleteSsoProvider,
  groupsOfOrg,
  providerIdFor,
  SsoError,
  type SsoRole,
  samlServiceProvider,
  saveSsoGroups,
  saveSsoProvider,
  ssoCallbackUrl,
  ssoProviderOf,
  trustedOriginsFromEnv,
  verifySsoDomains,
} from '@octadash/auth'
import { type SsoGroupRule, scimTokenOf } from '@octadash/db'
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
  return {
    provider,
    callbackUrl: ssoCallbackUrl(env.OCTADASH_URL, providerId),
    saml: samlServiceProvider(env.OCTADASH_URL, providerId),
  }
}

export type SaveSso = {
  org: { id: string; slug: string }
  userId: string
  domains: string
  defaultRole: SsoRole
} & (
  | { protocol: 'oidc'; issuer: string; clientId: string; clientSecret?: string }
  | { protocol: 'saml'; metadataUrl?: string; metadataXml?: string }
)

export function saveSso(input: SaveSso) {
  const { pool, env } = services()
  const common = {
    orgId: input.org.id,
    orgSlug: input.org.slug,
    userId: input.userId,
    domains: input.domains,
    defaultRole: input.defaultRole,
    trusted: trusted(),
    baseURL: env.OCTADASH_URL,
  }
  if (input.protocol === 'saml') {
    return saveSsoProvider(pool, {
      ...common,
      protocol: 'saml',
      ...(input.metadataUrl ? { metadataUrl: input.metadataUrl } : {}),
      ...(input.metadataXml ? { metadataXml: input.metadataXml } : {}),
    })
  }
  return saveSsoProvider(pool, {
    ...common,
    protocol: 'oidc',
    issuer: input.issuer,
    clientId: input.clientId,
    ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
  })
}

export const verifySso = (orgId: string) => verifySsoDomains(services().pool, orgId)
export const deleteSso = (orgId: string) => deleteSsoProvider(services().pool, orgId)

export { SsoError }

/** The groups settings and the SCIM token's state, for Settings › Single sign-on. */
export async function loadSsoGroups(orgId: string) {
  const { pool, db, env } = services()
  const [groups, scim] = await Promise.all([groupsOfOrg(pool, orgId), scimTokenOf(db, orgId)])
  return {
    groups,
    scim,
    scimUrl: `${env.OCTADASH_URL.replace(/\/+$/, '')}/api/auth/scim/v2`,
  }
}

/**
 * Saves the groups settings, then brings everyone the directory sent by SCIM
 * up to date with them (people who sign in by SSO change on their next sign-in).
 */
export async function saveGroups(
  orgId: string,
  input: { claim: string; required: boolean; rules: SsoGroupRule[] },
) {
  const saved = await saveSsoGroups(services().pool, orgId, input)
  await services()
    .auth.api.reconcileSCIMProjection({ body: { provisioningDomainId: orgId } })
    .catch(() => undefined)
  return saved
}
