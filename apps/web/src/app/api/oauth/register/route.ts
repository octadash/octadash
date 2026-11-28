import { type ClientAuthMethod, isAllowedRedirect, registerClient } from '@octadash/db'
import { services } from '@/server/context'
import { CORS, preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

const METHODS: ClientAuthMethod[] = ['none', 'client_secret_basic', 'client_secret_post']

function invalid(error: string, description: string) {
  return Response.json(
    { error, error_description: description },
    { status: 400, headers: { ...CORS, 'cache-control': 'no-store' } },
  )
}

/**
 * Dynamic client registration (RFC 7591): an AI app registers itself before
 * asking the person. Registering grants nothing; only the person's approval
 * does. Apps never approved are swept after a day.
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return invalid('invalid_client_metadata', 'The body must be JSON.')
  }
  const uris = body.redirect_uris
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > 10 ||
    !uris.every((u) => typeof u === 'string' && isAllowedRedirect(u))
  )
    return invalid(
      'invalid_redirect_uri',
      'redirect_uris must list 1 to 10 https, loopback http or app-scheme addresses.',
    )
  const requested = body.token_endpoint_auth_method ?? 'client_secret_basic'
  if (!METHODS.includes(requested as ClientAuthMethod))
    return invalid('invalid_client_metadata', 'Unsupported token_endpoint_auth_method.')
  const grants = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code']
  if (!grants.every((g) => g === 'authorization_code' || g === 'refresh_token'))
    return invalid('invalid_client_metadata', 'Only authorization_code and refresh_token.')

  const name = typeof body.client_name === 'string' ? body.client_name : ''
  const authMethod = requested as ClientAuthMethod
  const { id, secret } = await registerClient(services().db, {
    name,
    redirectUris: uris as string[],
    authMethod,
  })
  return Response.json(
    {
      client_id: id,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name.trim().slice(0, 100) || 'AI app',
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
    },
    { status: 201, headers: { ...CORS, 'cache-control': 'no-store' } },
  )
}

export const OPTIONS = preflight
