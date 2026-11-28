import {
  getClient,
  isAllowedRedirect,
  type OauthClient,
  redirectMatches,
  saveMetadataClient,
} from '@octadash/db'
import { assertPublicUrl, readLimited } from '@octadash/uptime/net'
import { services } from './context'

/**
 * OAuth for the MCP server, as the MCP authorization spec asks: the server
 * says where to authorize (protected resource metadata), the panel is the
 * authorization server, apps register themselves or are read from their
 * metadata address, and PKCE is required. Only what MCP apps use is here:
 * the authorization code flow and refresh tokens.
 */

export function issuer(): string {
  return services().env.OCTADASH_URL.replace(/\/+$/, '')
}

/** The MCP server's address: the resource every token is for. */
export function mcpResource(): string {
  return `${issuer()}/api/mcp`
}

export function resourceMetadataUrl(): string {
  return `${issuer()}/.well-known/oauth-protected-resource/api/mcp`
}

/** Apps in a browser (the MCP inspector) read these too. */
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
  'access-control-expose-headers': 'www-authenticate',
}

export function preflight() {
  return new Response(null, { status: 204, headers: CORS })
}

/** RFC 9728: where the MCP server sends apps to get a token. */
export function protectedResourceMetadata() {
  return {
    resource: mcpResource(),
    authorization_servers: [issuer()],
    bearer_methods_supported: ['header'],
    resource_name: 'Octadash',
    resource_documentation: 'https://docs.octadash.com/use/mcp',
  }
}

/** RFC 8414: the panel as authorization server. */
export function authorizationServerMetadata() {
  const base = issuer()
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: 'https://docs.octadash.com/use/mcp',
  }
}

/** A token is for this server only: an app that names another resource gets none. */
export function isOurResource(value: string | null | undefined): boolean {
  if (!value) return true
  const strip = (s: string) => s.replace(/\/+$/, '')
  return strip(value) === strip(mcpResource()) || strip(value) === strip(issuer())
}

/** A client id that is an https address with a path: the app's metadata document. */
export function isMetadataClientId(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.pathname.length > 1 && !url.hash
  } catch {
    return false
  }
}

const METADATA_MAX_AGE_MS = 86_400_000

/**
 * Reads an app's metadata document (Client ID Metadata Documents): a public
 * https address, a small JSON body, its client_id equal to the address and
 * acceptable redirect addresses. Kept for a day.
 */
async function fetchMetadataClient(id: string): Promise<OauthClient | null> {
  const url = new URL(id)
  try {
    await assertPublicUrl(url, false)
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const doc = JSON.parse(await readLimited(response, 16_384)) as {
      client_id?: unknown
      client_name?: unknown
      redirect_uris?: unknown
    }
    if (doc.client_id !== id) return null
    const redirectUris = Array.isArray(doc.redirect_uris)
      ? doc.redirect_uris.filter((u): u is string => typeof u === 'string' && isAllowedRedirect(u))
      : []
    if (redirectUris.length === 0) return null
    const name = typeof doc.client_name === 'string' ? doc.client_name : url.hostname
    await saveMetadataClient(services().db, { id, name, redirectUris })
    return getClient(services().db, id)
  } catch {
    return null
  }
}

/** The app behind a client id: registered here, or read from its address. */
export async function resolveClient(id: string): Promise<OauthClient | null> {
  if (!id || id.length > 2000) return null
  const known = await getClient(services().db, id)
  if (known && !known.fromMetadata) return known
  if (!isMetadataClientId(id)) return null
  const fresh =
    known?.fetchedAt && Date.now() - known.fetchedAt.getTime() < METADATA_MAX_AGE_MS
      ? known
      : await fetchMetadataClient(id)
  return fresh ?? known
}

export interface AuthorizeRequest {
  client: OauthClient
  redirectUri: string
  state: string | null
  codeChallenge: string
}

export type AuthorizeCheck =
  /** Nowhere safe to send the person back: the page shows the problem. */
  | { kind: 'page'; reason: 'client' | 'redirect' }
  /** The app asked wrongly: it hears so at its own address. */
  | { kind: 'redirect'; url: string }
  | { kind: 'ok'; request: AuthorizeRequest }

/** The address the app gets back, with the code or the error, its state and who answered. */
export function backTo(redirectUri: string, params: Record<string, string | null>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value)
  }
  url.searchParams.set('iss', issuer())
  return url.toString()
}

/** Checks an authorization request the way RFC 6749 and OAuth 2.1 order it. */
export async function checkAuthorize(
  params: Record<string, string | undefined>,
): Promise<AuthorizeCheck> {
  const client = await resolveClient(params.client_id ?? '')
  if (!client) return { kind: 'page', reason: 'client' }
  const redirectUri = params.redirect_uri ?? client.redirectUris[0] ?? ''
  if (
    !redirectUri ||
    !isAllowedRedirect(redirectUri) ||
    !redirectMatches(client.redirectUris, redirectUri)
  )
    return { kind: 'page', reason: 'redirect' }
  const state = params.state ?? null
  const fail = (error: string, description: string) => ({
    kind: 'redirect' as const,
    url: backTo(redirectUri, { error, error_description: description, state }),
  })
  if (params.response_type !== 'code')
    return fail('unsupported_response_type', 'Only response_type=code is supported.')
  const challenge = params.code_challenge ?? ''
  if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required.')
  if (!isOurResource(params.resource))
    return fail('invalid_target', 'Tokens here are only for this Octadash MCP server.')
  return { kind: 'ok', request: { client, redirectUri, state, codeChallenge: challenge } }
}
