import { randomBytes, X509Certificate } from 'node:crypto'
import { lookup, resolveTxt } from 'node:dns/promises'
import { isPublicRoutableHost } from '@better-auth/core/utils/host'
import { computeDiscoveryUrl, DiscoveryError, discoverOIDCConfig } from '@better-auth/sso'
import type pg from 'pg'
import * as samlifyNamespace from 'samlify'
import { withGroupsMapping } from './sso-groups'

/**
 * Single sign-on with OpenID Connect or SAML 2.0, one identity provider per
 * organization.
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

/** How the organization's provider speaks: OpenID Connect or SAML 2.0. */
export const SSO_PROTOCOLS = ['oidc', 'saml'] as const
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number]

/**
 * samlify is CommonJS without named exports Node can see: plain Node puts it
 * all under `default`, bundlers spread it. Take whichever holds it.
 */
const samlify: typeof samlifyNamespace =
  typeof samlifyNamespace.IdPMetadata === 'function'
    ? samlifyNamespace
    : (samlifyNamespace as unknown as { default: typeof samlifyNamespace }).default
const IdPMetadata = (xml: string) => samlify.IdPMetadata(xml)

/** SAML: Octadash asks for the email address as the NameID. */
export const SAML_EMAIL_FORMAT = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'
/** The most a metadata document may weigh, like the plugin's own limit. */
const SAML_METADATA_MAX_BYTES = 100 * 1024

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
      | 'invalid_metadata'
      | 'metadata_failed'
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
  protocol: SsoProtocol
  /** OpenID Connect: the issuer address. SAML: the identity provider's entity ID. */
  issuer: string
  /** OpenID Connect only. */
  clientId: string
  /** SAML only: what its metadata says. */
  saml: {
    /** Where people are sent to sign in. */
    ssoUrl: string
    /** Where the metadata was read from, to read it again on an edit; null when pasted. */
    metadataUrl: string | null
    /** When the signing certificate stops being valid (the earliest, if several). */
    certificateExpires: string | null
  } | null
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
  samlConfig: string | null
  domain: string
  domainVerified: boolean | null
  defaultRole: string | null
  domainToken: string | null
}

const isRole = (value: unknown): value is SsoRole => SSO_ROLES.includes(value as SsoRole)

/** What Octadash keeps in `samlConfig` besides the plugin's own fields. */
interface StoredSaml {
  entryPoint?: string
  idpMetadata?: { metadata?: string }
  metadataUrl?: string | null
}

function toProvider(row: Row): SsoProvider {
  const config = JSON.parse(row.oidcConfig ?? '{}') as { clientId?: string }
  const saml = row.samlConfig ? (JSON.parse(row.samlConfig) as StoredSaml) : null
  const domains = row.domain.split(',').filter(Boolean)
  return {
    id: row.id,
    providerId: row.providerId,
    organizationId: row.organizationId,
    protocol: saml ? 'saml' : 'oidc',
    issuer: row.issuer,
    clientId: saml ? '' : (config.clientId ?? ''),
    saml: saml
      ? {
          ssoUrl: saml.entryPoint ?? '',
          metadataUrl: saml.metadataUrl ?? null,
          certificateExpires: certificatesExpire(
            readCertificates(saml.idpMetadata?.metadata ?? ''),
          ),
        }
      : null,
    domains,
    verified: row.domainVerified === true,
    defaultRole: isRole(row.defaultRole) ? row.defaultRole : 'member',
    record: {
      value: `${DOMAIN_RECORD_VALUE}${row.domainToken ?? ''}`,
      names: domains.map((d) => `${DOMAIN_RECORD_PREFIX}.${d}`),
    },
  }
}

const COLUMNS = `id, "providerId", "organizationId", issuer, "oidcConfig", "samlConfig", domain, "domainVerified", "defaultRole", "domainToken"`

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
 * What the identity provider needs to know about Octadash for SAML: the
 * entity ID (also the address of Octadash's metadata, which the provider can
 * read instead of typing), and where it posts the answer (the ACS).
 */
export function samlServiceProvider(baseURL: string, providerId: string) {
  const base = `${baseURL.replace(/\/+$/, '')}/api/auth/sso/saml2/sp`
  const metadataUrl = `${base}/metadata?providerId=${encodeURIComponent(providerId)}`
  return { entityId: metadataUrl, metadataUrl, acsUrl: `${base}/acs/${providerId}` }
}

/** The signing certificates of a metadata document, as PEM. */
function readCertificates(xml: string): string[] {
  if (!xml) return []
  try {
    const found = IdPMetadata(xml).getX509Certificate('signing')
    return (Array.isArray(found) ? found : found ? [found] : []).map(
      (c) =>
        `-----BEGIN CERTIFICATE-----\n${c.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----`,
    )
  } catch {
    return []
  }
}

/** The earliest end of validity among the certificates, or null. */
function certificatesExpire(pems: string[]): string | null {
  const ends = pems.flatMap((pem) => {
    try {
      return [new Date(new X509Certificate(pem).validTo).toISOString()]
    } catch {
      return []
    }
  })
  return ends.sort()[0] ?? null
}

export interface SamlIdentityProvider {
  entityId: string
  ssoUrl: string
  certificates: string[]
}

/**
 * Reads an identity provider's SAML metadata: its entity ID, where people
 * sign in (HTTP-Redirect, which is how Octadash sends them) and the
 * certificate its answers are signed with. Refuses what can't work.
 */
export function readIdpMetadata(xml: string): SamlIdentityProvider {
  const text = xml.trim()
  if (!text) throw new SsoError('invalid_metadata', 'Give the SAML metadata.')
  if (Buffer.byteLength(text) > SAML_METADATA_MAX_BYTES)
    throw new SsoError('invalid_metadata', 'The metadata is larger than 100 KB.')
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new SsoError('invalid_metadata', 'The metadata may not declare a DOCTYPE or entities.')
  let meta: ReturnType<typeof IdPMetadata>
  try {
    meta = IdPMetadata(text)
  } catch {
    throw new SsoError('invalid_metadata', "That isn't SAML identity provider metadata.")
  }
  const entityId = (() => {
    try {
      return meta.getEntityID()?.trim() ?? ''
    } catch {
      return ''
    }
  })()
  if (!entityId)
    throw new SsoError('invalid_metadata', "The metadata doesn't name the provider (entityID).")
  const redirect = (() => {
    try {
      return meta.getSingleSignOnService('redirect')
    } catch {
      return undefined
    }
  })()
  const ssoUrl = typeof redirect === 'string' ? redirect : ''
  let parsed: URL | null = null
  try {
    parsed = ssoUrl ? new URL(ssoUrl) : null
  } catch {
    parsed = null
  }
  if (!parsed || !/^https?:$/.test(parsed.protocol))
    throw new SsoError(
      'invalid_metadata',
      'The metadata has no sign-in address with the HTTP-Redirect binding.',
    )
  const certificates = readCertificates(text)
  if (certificates.length === 0)
    throw new SsoError('invalid_metadata', 'The metadata has no signing certificate.')
  if (meta.isWantAuthnRequestsSigned())
    throw new SsoError(
      'invalid_metadata',
      'The provider asks for signed sign-in requests. Turn that off in the provider: its answers are what Octadash checks.',
    )
  return { entityId, ssoUrl, certificates }
}

/**
 * Reads the metadata from the provider's address, with the issuer's rules: an
 * https address on a public network (or trusted), no redirects, 100 KB at most.
 */
export async function fetchIdpMetadata(address: string, trusted: string[]): Promise<string> {
  const url = await assertIssuerAllowed(address.trim(), trusted)
  let response: Response
  try {
    response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { accept: 'application/samlmetadata+xml, application/xml, text/xml' },
    })
  } catch {
    throw new SsoError('metadata_failed', `Couldn't reach ${url.origin}.`, url.origin)
  }
  if (!response.ok)
    throw new SsoError(
      'metadata_failed',
      `${url.origin} answered ${response.status} for the metadata.`,
      url.origin,
    )
  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > SAML_METADATA_MAX_BYTES)
    throw new SsoError('invalid_metadata', 'The metadata is larger than 100 KB.')
  const text = await response.text()
  if (Buffer.byteLength(text) > SAML_METADATA_MAX_BYTES)
    throw new SsoError('invalid_metadata', 'The metadata is larger than 100 KB.')
  return text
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

interface SsoCommon {
  orgId: string
  orgSlug: string
  /** Who sets it up: Better Auth keeps them as the provider's creator. */
  userId: string
  domains: string
  defaultRole: SsoRole
  /** OCTADASH_SSO_TRUSTED_ORIGINS. */
  trusted: string[]
  /** The panel's address (OCTADASH_URL): SAML names Octadash by it. */
  baseURL?: string
}

export interface OidcInput extends SsoCommon {
  protocol?: 'oidc'
  issuer: string
  clientId: string
  /** Leave out on an edit to keep the saved one. */
  clientSecret?: string
}

export interface SamlInput extends SsoCommon {
  protocol: 'saml'
  baseURL: string
  /** Where the provider publishes its metadata; read now, and again on each edit. */
  metadataUrl?: string
  /** The metadata itself, when the provider gives a file. Wins over the address. */
  metadataXml?: string
}

export type SsoInput = OidcInput | SamlInput

/** What the row will hold for the chosen protocol. */
interface Configured {
  issuer: string
  oidcConfig: string | null
  samlConfig: string | null
}

async function configureOidc(
  pool: pg.Pool,
  input: OidcInput,
  current: SsoProvider | null,
): Promise<Configured> {
  const clientId = input.clientId.trim()
  if (!clientId) throw new SsoError('invalid_issuer', 'Give the client ID.')
  const secret = input.clientSecret?.trim()
  // The saved secret is kept only while the provider stays OpenID Connect.
  const savedSecret =
    current?.protocol === 'oidc'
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
  const endpoints = await discoverIssuer(input.issuer, input.trusted)
  return {
    issuer: endpoints.issuer,
    oidcConfig: JSON.stringify({
      ...endpoints,
      clientId,
      clientSecret,
      pkce: true,
      scopes: ['openid', 'email', 'profile'],
      overrideUserInfo: false,
    }),
    samlConfig: null,
  }
}

async function configureSaml(
  pool: pg.Pool,
  input: SamlInput,
  providerId: string,
  current: SsoProvider | null,
): Promise<Configured> {
  const pasted = input.metadataXml?.trim()
  const address = input.metadataUrl?.trim() || null
  let xml = pasted || ''
  if (!xml && address) xml = await fetchIdpMetadata(address, input.trusted)
  if (!xml && current?.protocol === 'saml') {
    // An edit that gives no metadata keeps what was read before.
    const saved = (
      await pool.query<{ samlConfig: string | null }>(
        `select "samlConfig" from auth_sso_provider where id = $1`,
        [current.id],
      )
    ).rows[0]?.samlConfig
    xml = (JSON.parse(saved ?? '{}') as StoredSaml).idpMetadata?.metadata ?? ''
  }
  if (!xml)
    throw new SsoError('invalid_metadata', 'Give the metadata address or the metadata file.')
  const idp = readIdpMetadata(xml)
  const sp = samlServiceProvider(input.baseURL, providerId)
  return {
    issuer: idp.entityId,
    oidcConfig: null,
    samlConfig: JSON.stringify({
      issuer: sp.entityId,
      entryPoint: idp.ssoUrl,
      idpMetadata: { metadata: xml.trim() },
      // Every assertion must carry the provider's signature (SAML2Int).
      wantAssertionsSigned: true,
      identifierFormat: SAML_EMAIL_FORMAT,
      metadataUrl: pasted ? null : address,
    }),
  }
}

/**
 * Creates or changes the organization's provider. Reads the provider's
 * configuration (OpenID discovery or SAML metadata) first, so a mistake fails
 * here and not at sign-in.
 *
 * A new domain needs proving again. A new issuer, or a change of protocol, is
 * another set of people (another subject space), so the sign-ins linked to
 * the old one are forgotten and each person is matched again by email on
 * their next sign-in.
 */
export async function saveSsoProvider(pool: pg.Pool, input: SsoInput): Promise<SsoProvider> {
  const domains = parseDomains(input.domains)
  const current = await ssoProviderOf(pool, input.orgId)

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

  const providerId = current?.providerId ?? providerIdFor(input.orgSlug)
  const protocol: SsoProtocol = input.protocol === 'saml' ? 'saml' : 'oidc'
  const configured =
    input.protocol === 'saml'
      ? await configureSaml(pool, input, providerId, current)
      : await configureOidc(pool, input, current)
  const domainList = domains.join(',')
  const role = isRole(input.defaultRole) ? input.defaultRole : 'member'
  // The groups claim chosen in the groups settings stays mapped (sso-groups.ts).
  if (current) {
    const claim = (
      await pool.query<{ groupsClaim: string | null }>(
        `select "groupsClaim" from auth_sso_provider where id = $1`,
        [current.id],
      )
    ).rows[0]?.groupsClaim
    if (claim) {
      configured.oidcConfig = withGroupsMapping(configured.oidcConfig, claim)
      configured.samlConfig = withGroupsMapping(configured.samlConfig, claim)
    }
  }

  if (!current) {
    await pool.query(
      `insert into auth_sso_provider
         (id, issuer, "oidcConfig", "samlConfig", "userId", "providerId", "organizationId", domain,
          "domainVerified", "defaultRole", "domainToken")
       values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, false, $8, $9)`,
      [
        configured.issuer,
        configured.oidcConfig,
        configured.samlConfig,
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
    const sameSubjects = current.issuer === configured.issuer && current.protocol === protocol
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query(
        `update auth_sso_provider
           set issuer = $2, "oidcConfig" = $3, "samlConfig" = $4, domain = $5,
               "defaultRole" = $6, "domainVerified" = $7
         where id = $1`,
        [
          current.id,
          configured.issuer,
          configured.oidcConfig,
          configured.samlConfig,
          domainList,
          role,
          current.verified && sameDomains,
        ],
      )
      if (!sameSubjects) {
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
 * starts clean. The SCIM token stops too.
 */
export async function deleteSsoProvider(pool: pg.Pool, orgId: string): Promise<boolean> {
  const provider = await ssoProviderOf(pool, orgId)
  if (!provider) return false
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(`delete from auth_account where "providerId" = $1`, [provider.providerId])
    await client.query(`delete from auth_sso_provider where id = $1`, [provider.id])
    // SCIM adds only people at the provider's proven domains: without it, the token stops.
    await client.query(`delete from scim_token where org_id = $1`, [orgId])
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
  return true
}
