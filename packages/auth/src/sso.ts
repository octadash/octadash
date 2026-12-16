import { randomBytes } from 'node:crypto'
import { lookup, resolveTxt } from 'node:dns/promises'
import { isPublicRoutableHost } from '@better-auth/core/utils/host'
import { computeDiscoveryUrl, DiscoveryError, discoverOIDCConfig } from '@better-auth/sso'
import type pg from 'pg'

/**
 * Single sign-on with OpenID Connect, one identity provider per organization.
 *
 * Better Auth's SSO plugin signs people in (`/sign-in/sso`, the callback) and
 * reads the `auth_sso_provider` table. Octadash writes that table itself, here,
 * so the panel, the MCP and the API manage it the same way and with the same
 * checks; the plugin's own management endpoints are turned off (see options.ts).
 *
 * A provider signs nobody in until every one of its email domains is proven by
 * a DNS TXT record: whoever controls the domain controls its addresses, so only
 * then may it create accounts and reach existing ones.
 */

/** The roles a person who arrives by SSO gets in the organization. Never owner. */
export const SSO_ROLES = ['viewer', 'member', 'admin'] as const
export type SsoRole = (typeof SSO_ROLES)[number]

/** Where the TXT record goes: `_octadash.<domain>`. */
export const DOMAIN_RECORD_PREFIX = '_octadash'
/** The TXT record's value starts with this, then the organization's token. */
export const DOMAIN_RECORD_VALUE = 'octadash-verify='

/** Webmail and other shared domains: nobody owns their addresses but the mail provider. */
const SHARED_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.com.br',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.com',
  'gmx.net',
  'yandex.com',
  'zoho.com',
  'mail.com',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'ig.com.br',
])

export class SsoError extends Error {
  constructor(
    readonly code:
      | 'invalid_domain'
      | 'shared_domain'
      | 'domain_taken'
      | 'invalid_issuer'
      | 'private_issuer'
      | 'discovery_failed'
      | 'secret_required'
      | 'not_found',
    message: string,
    /** The domain or address the message is about, for translated messages. */
    readonly detail = '',
  ) {
    super(message)
    this.name = 'SsoError'
  }
}

/** `Acme.com, eng.acme.com` → `['acme.com', 'eng.acme.com']`, or an error naming the bad one. */
export function parseDomains(text: string): string[] {
  const domains = [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((d) => d.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, ''))
        .filter(Boolean),
    ),
  ]
  if (domains.length === 0) throw new SsoError('invalid_domain', 'Give at least one email domain.')
  for (const domain of domains) {
    const labels = domain.split('.')
    const valid =
      domain.length <= 253 &&
      labels.length >= 2 &&
      labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) &&
      /[a-z]/.test(labels[labels.length - 1] ?? '')
    if (!valid) throw new SsoError('invalid_domain', `"${domain}" is not an email domain.`, domain)
    if (SHARED_DOMAINS.has(domain))
      throw new SsoError(
        'shared_domain',
        `${domain} is a shared mail service: its addresses belong to many people, so it can't sign in through one organization's provider.`,
        domain,
      )
  }
  return domains
}

/** True when the address is at one of the domains or a subdomain of one. */
export function emailInDomains(email: string, domains: string[]): boolean {
  const at = email.lastIndexOf('@')
  if (at < 0) return false
  const host = email.slice(at + 1).toLowerCase()
  return domains.some((d) => host === d || host.endsWith(`.${d}`))
}

/** OCTADASH_SSO_TRUSTED_ORIGINS: identity providers on a private network, as origins. */
export function trustedOriginsFromEnv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .flatMap((v) => {
      try {
        return [new URL(v).origin]
      } catch {
        return []
      }
    })
}

export interface SsoProvider {
  id: string
  providerId: string
  organizationId: string
  issuer: string
  clientId: string
  domains: string[]
  verified: boolean
  defaultRole: SsoRole
  /** The TXT record that proves the domains: the same value on each. */
  record: { value: string; names: string[] }
}

interface Row {
  id: string
  providerId: string
  organizationId: string
  issuer: string
  oidcConfig: string | null
  domain: string
  domainVerified: boolean | null
  defaultRole: string | null
  domainToken: string | null
}

const isRole = (value: unknown): value is SsoRole => SSO_ROLES.includes(value as SsoRole)

function toProvider(row: Row): SsoProvider {
  const config = JSON.parse(row.oidcConfig ?? '{}') as { clientId?: string }
  const domains = row.domain.split(',').filter(Boolean)
  return {
    id: row.id,
    providerId: row.providerId,
    organizationId: row.organizationId,
    issuer: row.issuer,
    clientId: config.clientId ?? '',
    domains,
    verified: row.domainVerified === true,
    defaultRole: isRole(row.defaultRole) ? row.defaultRole : 'member',
    record: {
      value: `${DOMAIN_RECORD_VALUE}${row.domainToken ?? ''}`,
      names: domains.map((d) => `${DOMAIN_RECORD_PREFIX}.${d}`),
    },
  }
}

const COLUMNS = `id, "providerId", "organizationId", issuer, "oidcConfig", domain, "domainVerified", "defaultRole", "domainToken"`

/** The organization's provider, or null. */
export async function ssoProviderOf(pool: pg.Pool, orgId: string): Promise<SsoProvider | null> {
  const { rows } = await pool.query<Row>(
    `select ${COLUMNS} from auth_sso_provider where "organizationId" = $1 order by "providerId" limit 1`,
    [orgId],
  )
  return rows[0] ? toProvider(rows[0]) : null
}

/** True when some organization of the install can sign in by SSO (its domains are proven). */
export async function ssoOffered(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query<{ exists: boolean }>(
    `select exists (select 1 from auth_sso_provider where "domainVerified" = true) as exists`,
  )
  return rows[0]?.exists ?? false
}

/**
 * The id in the callback address (`/api/auth/sso/callback/<id>`): the
 * organization's slug, which stays, so the address the identity provider
 * holds is known before saving and doesn't change on edits.
 */
export function providerIdFor(orgSlug: string): string {
  const base = orgSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `sso-${base || 'org'}`
}

/** The address to give the identity provider as the redirect (callback) URI. */
export function ssoCallbackUrl(baseURL: string, providerId: string): string {
  return `${baseURL.replace(/\/+$/, '')}/api/auth/sso/callback/${providerId}`
}

/**
 * Refuses an issuer the server should not fetch: not https, or a host on a
 * private network, unless the install trusts its origin
 * (OCTADASH_SSO_TRUSTED_ORIGINS). Checks the address the name resolves to,
 * not only the name.
 */
export async function assertIssuerAllowed(issuer: string, trusted: string[]): Promise<URL> {
  let url: URL
  try {
    url = new URL(issuer)
  } catch {
    throw new SsoError('invalid_issuer', `"${issuer}" is not an address.`)
  }
  if (trusted.includes(url.origin)) return url
  if (url.protocol !== 'https:')
    throw new SsoError('invalid_issuer', 'The issuer must be an https address.')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const privateHost = () =>
    new SsoError(
      'private_issuer',
      `${url.host} is on a private network. To use an identity provider inside your network, add ${url.origin} to OCTADASH_SSO_TRUSTED_ORIGINS.`,
      url.origin,
    )
  if (!isPublicRoutableHost(host)) throw privateHost()
  const addresses = await lookup(host, { all: true }).catch(() => {
    throw new SsoError(
      'discovery_failed',
      `Couldn't find ${url.host}. Check the issuer address.`,
      url.origin,
    )
  })
  if (addresses.some((a) => !isPublicRoutableHost(a.address))) throw privateHost()
  return url
}

export interface OidcEndpoints {
  issuer: string
  discoveryEndpoint: string
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksEndpoint: string
  userInfoEndpoint?: string
  tokenEndpointAuthentication: 'client_secret_basic' | 'client_secret_post'
}

/** Reads the provider's `/.well-known/openid-configuration`. */
export async function discoverIssuer(issuer: string, trusted: string[]): Promise<OidcEndpoints> {
  const clean = issuer.trim().replace(/\/+$/, '')
  const url = await assertIssuerAllowed(clean, trusted)
  const discoveryUrl = computeDiscoveryUrl(clean)
  // The host was checked above; the endpoints the document lists must be
  // public or trusted too. Better Auth checks them again on every sign-in.
  const allowed = (value: string) => {
    try {
      const u = new URL(value)
      return (
        value === discoveryUrl ||
        trusted.includes(u.origin) ||
        (u.protocol === 'https:' && isPublicRoutableHost(u.hostname.replace(/^\[|\]$/g, '')))
      )
    } catch {
      return false
    }
  }
  try {
    const found = await discoverOIDCConfig({ issuer: clean, isTrustedOrigin: allowed })
    const auth = found.tokenEndpointAuthentication
    return {
      issuer: found.issuer,
      discoveryEndpoint: found.discoveryEndpoint,
      authorizationEndpoint: found.authorizationEndpoint ?? '',
      tokenEndpoint: found.tokenEndpoint ?? '',
      jwksEndpoint: found.jwksEndpoint ?? '',
      ...(found.userInfoEndpoint ? { userInfoEndpoint: found.userInfoEndpoint } : {}),
      tokenEndpointAuthentication: auth === 'client_secret_post' ? auth : 'client_secret_basic',
    }
  } catch (error) {
    if (error instanceof DiscoveryError) {
      throw new SsoError(
        'discovery_failed',
        `Couldn't read ${url.origin}'s OpenID configuration (${error.code}): ${error.message}`,
        url.origin,
      )
    }
    throw error
  }
}

export interface SsoInput {
  orgId: string
  orgSlug: string
  /** Who sets it up: Better Auth keeps them as the provider's creator. */
  userId: string
  issuer: string
  clientId: string
  /** Leave out on an edit to keep the saved one. */
  clientSecret?: string
  domains: string
  defaultRole: SsoRole
  /** OCTADASH_SSO_TRUSTED_ORIGINS. */
  trusted: string[]
}

/**
 * Creates or changes the organization's provider. Reads the provider's
 * configuration first, so a wrong issuer fails here and not at sign-in.
 *
 * A new domain needs proving again. A new issuer is another set of people
 * (another `sub` space), so the sign-ins linked to the old one are forgotten
 * and each person is matched again by email on their next sign-in.
 */
export async function saveSsoProvider(pool: pg.Pool, input: SsoInput): Promise<SsoProvider> {
  const domains = parseDomains(input.domains)
  const clientId = input.clientId.trim()
  if (!clientId) throw new SsoError('invalid_issuer', 'Give the client ID.')
  const current = await ssoProviderOf(pool, input.orgId)
  const secret = input.clientSecret?.trim()
  const savedSecret = current
    ? (
        await pool.query<{ oidcConfig: string | null }>(
          `select "oidcConfig" from auth_sso_provider where id = $1`,
          [current.id],
        )
      ).rows[0]?.oidcConfig
    : null
  const clientSecret =
    secret || (JSON.parse(savedSecret ?? '{}') as { clientSecret?: string }).clientSecret
  if (!clientSecret) throw new SsoError('secret_required', 'Give the client secret.')

  // A domain belongs to one organization: its addresses sign in to one place.
  const { rows: taken } = await pool.query<{ domain: string }>(
    `select domain from auth_sso_provider where "organizationId" <> $1`,
    [input.orgId],
  )
  const others = new Set(taken.flatMap((r) => r.domain.split(',')))
  const clash = domains.find((d) => others.has(d))
  if (clash)
    throw new SsoError(
      'domain_taken',
      `${clash} already signs in through another organization.`,
      clash,
    )

  const endpoints = await discoverIssuer(input.issuer, input.trusted)
  const providerId = current?.providerId ?? providerIdFor(input.orgSlug)
  const oidcConfig = JSON.stringify({
    ...endpoints,
    clientId,
    clientSecret,
    pkce: true,
    scopes: ['openid', 'email', 'profile'],
    overrideUserInfo: false,
  })
  const domainList = domains.join(',')
  const role = isRole(input.defaultRole) ? input.defaultRole : 'member'

  if (!current) {
    await pool.query(
      `insert into auth_sso_provider
         (id, issuer, "oidcConfig", "userId", "providerId", "organizationId", domain,
          "domainVerified", "defaultRole", "domainToken")
       values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, false, $7, $8)`,
      [
        endpoints.issuer,
        oidcConfig,
        input.userId,
        providerId,
        input.orgId,
        domainList,
        role,
        randomBytes(18).toString('base64url'),
      ],
    )
  } else {
    const sameDomains = domains.every((d) => current.domains.includes(d))
    const sameIssuer = current.issuer === endpoints.issuer
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        `update auth_sso_provider
           set issuer = $2, "oidcConfig" = $3, domain = $4, "defaultRole" = $5,
               "domainVerified" = $6
         where id = $1`,
        [
          current.id,
          endpoints.issuer,
          oidcConfig,
          domainList,
          role,
          current.verified && sameDomains,
        ],
      )
      if (!sameIssuer) {
        await client.query(`delete from auth_account where "providerId" = $1`, [providerId])
      }
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }
  const saved = await ssoProviderOf(pool, input.orgId)
  if (!saved) throw new SsoError('not_found', 'The provider was not saved.')
  return saved
}

export interface DomainCheck {
  domain: string
  name: string
  found: boolean
}

/**
 * Looks for the TXT record on every domain. All found: the provider is
 * verified and starts signing people in. `resolve` is for tests.
 */
export async function verifySsoDomains(
  pool: pg.Pool,
  orgId: string,
  resolve: (name: string) => Promise<string[][]> = resolveTxt,
): Promise<{ verified: boolean; domains: DomainCheck[] }> {
  const provider = await ssoProviderOf(pool, orgId)
  if (!provider) throw new SsoError('not_found', 'This organization has no single sign-on yet.')
  const domains = await Promise.all(
    provider.domains.map(async (domain) => {
      const name = `${DOMAIN_RECORD_PREFIX}.${domain}`
      const records = await resolve(name).catch(() => [] as string[][])
      const found = records.some((parts) => parts.join('').trim() === provider.record.value)
      return { domain, name, found }
    }),
  )
  const verified = domains.every((d) => d.found)
  if (verified !== provider.verified) {
    await pool.query(`update auth_sso_provider set "domainVerified" = $2 where id = $1`, [
      provider.id,
      verified,
    ])
  }
  return { verified, domains }
}

/**
 * Turns single sign-on off. People who came by SSO keep their accounts and
 * membership; the links to this provider go, so a provider set up later
 * starts clean.
 */
export async function deleteSsoProvider(pool: pg.Pool, orgId: string): Promise<boolean> {
  const provider = await ssoProviderOf(pool, orgId)
  if (!provider) return false
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(`delete from auth_account where "providerId" = $1`, [provider.providerId])
    await client.query(`delete from auth_sso_provider where id = $1`, [provider.id])
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
  return true
}
