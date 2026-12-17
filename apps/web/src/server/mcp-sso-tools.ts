import { z } from 'zod'
import { services } from './context'
import { panelUrl, type Tool } from './mcp-shared'
import { canManage } from './session'
import { loadSso, loadSsoGroups, verifySso } from './sso'

/**
 * Single sign-on through the MCP and the API: its state, the DNS record that
 * proves the domains, and checking it. Setting it up takes a client secret or
 * a provider's signing certificate and lets an identity provider create accounts, so that stays in the panel
 * (panel_page sso), like members and invitations.
 */

async function orgFor(orgId: string, userId: string) {
  const row = await services()
    .db.selectFrom('auth_organization')
    .innerJoin('auth_member', 'auth_member.organizationId', 'auth_organization.id')
    .select(['auth_organization.id', 'auth_organization.slug', 'auth_member.role'])
    .where('auth_organization.id', '=', orgId)
    .where('auth_member.userId', '=', userId)
    .executeTakeFirst()
  if (!row || !canManage(row.role))
    throw new Error('Single sign-on is for owners and admins of the organization.')
  return row
}

const page = () => `${panelUrl(services().env.OCTADASH_URL)}/settings/sso`

export const SSO_TOOLS: Tool[] = [
  {
    name: 'sso',
    needs: [['settings', 'read']],
    title: 'Single sign-on',
    description:
      "The organization's single sign-on (OpenID Connect or SAML 2.0): whether it is set up and on, the protocol, the identity provider (OpenID: issuer and client ID, never the secret; SAML: the provider's entity ID, its sign-in address and when its signing certificate ends), the email domains it speaks for, the role new people get, what to give the provider (OpenID: the callback address; SAML: the ACS address, Octadash's entity ID and metadata address), the DNS TXT record that proves the domains, the groups from the provider (the claim or attribute read at sign-in, whether a listed group is required, and what each group gives: role, products and areas), and SCIM (its address, and whether the directory has a token, when made and last used; never the token). Nobody signs in through it until every domain has the record; verify_sso_domains checks it. Setting it up, changing it or turning it off, the group rules and the SCIM token are done by an owner or admin in the panel (panel_page sso): they decide who gets an account and what they see.",
    input: z.object({}),
    async run(_, { orgId, userId }) {
      const org = await orgFor(orgId, userId)
      const [{ provider, callbackUrl, saml }, { groups, scim, scimUrl }] = await Promise.all([
        loadSso(org),
        loadSsoGroups(org.id),
      ])
      const give = {
        callback_url: callbackUrl,
        saml: { acs_url: saml.acsUrl, entity_id: saml.entityId, metadata_url: saml.metadataUrl },
      }
      if (!provider) return { set_up: false, ...give, page: page() }
      return {
        set_up: true,
        on: provider.verified,
        protocol: provider.protocol,
        issuer: provider.issuer,
        ...(provider.saml
          ? {
              sso_url: provider.saml.ssoUrl,
              metadata_url: provider.saml.metadataUrl,
              certificate_expires: provider.saml.certificateExpires,
            }
          : { client_id: provider.clientId }),
        domains: provider.domains,
        default_role: provider.defaultRole,
        ...(provider.protocol === 'saml' ? { saml: give.saml } : { callback_url: callbackUrl }),
        dns_record: provider.verified
          ? null
          : { type: 'TXT', names: provider.record.names, value: provider.record.value },
        groups: {
          claim: groups.claim || null,
          required: groups.required,
          rules: groups.rules.map((r) => ({
            group: r.group,
            role: r.role,
            products:
              r.access === null || r.access.allProducts
                ? 'all'
                : { product_ids: r.access.projectIds, group_ids: r.access.groupIds },
            areas: r.access?.areas ?? 'all',
          })),
        },
        scim: {
          url: scimUrl,
          token: scim
            ? {
                ends_with: scim.hint,
                created_at: scim.createdAt.toISOString(),
                last_used_at: scim.lastUsedAt?.toISOString() ?? null,
              }
            : null,
        },
        page: page(),
      }
    },
  },
  {
    name: 'verify_sso_domains',
    needs: [['settings', 'write']],
    title: 'Check the single sign-on DNS record',
    description:
      "Looks for the TXT record (from sso) on each email domain of the organization's single sign-on. Found on all: single sign-on is on and people at those domains can sign in. Answers which domains still miss it; DNS can take a few minutes to show a new record.",
    input: z.object({}),
    writes: true,
    async run(_, { orgId, userId }) {
      await orgFor(orgId, userId)
      const result = await verifySso(orgId)
      return {
        on: result.verified,
        domains: result.domains.map((d) => ({ domain: d.domain, record: d.name, found: d.found })),
      }
    },
  },
]
