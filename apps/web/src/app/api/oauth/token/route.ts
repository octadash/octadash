import { clientSecretMatches, type IssuedTokens, redeemCode, refreshTokens } from '@octadash/db'
import { services } from '@/server/context'
import { CORS, isOurResource, preflight, resolveClient } from '@/server/oauth'

export const dynamic = 'force-dynamic'

const NO_STORE = { ...CORS, 'cache-control': 'no-store', pragma: 'no-cache' }

function fail(error: string, description: string, status = 400) {
  return Response.json({ error, error_description: description }, { status, headers: NO_STORE })
}

/** client_secret_basic: "Basic base64(id:secret)", each part form-encoded. */
function basicCredentials(header: string | null): { id: string; secret: string } | null {
  if (!header?.toLowerCase().startsWith('basic ')) return null
  const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
  const at = decoded.indexOf(':')
  if (at < 0) return null
  return {
    id: decodeURIComponent(decoded.slice(0, at)),
    secret: decodeURIComponent(decoded.slice(at + 1)),
  }
}

function issued(tokens: IssuedTokens) {
  return Response.json(
    {
      access_token: tokens.accessToken,
      token_type: 'Bearer',
      expires_in: tokens.expiresIn,
      refresh_token: tokens.refreshToken,
    },
    { headers: NO_STORE },
  )
}

/** The token endpoint: a code for tokens (with PKCE), or a refresh for new ones. */
export async function POST(request: Request) {
  let form: URLSearchParams
  try {
    form = new URLSearchParams(await request.text())
  } catch {
    return fail('invalid_request', 'The body must be form-encoded.')
  }
  const basic = basicCredentials(request.headers.get('authorization'))
  const clientId = basic?.id ?? form.get('client_id') ?? ''
  const secret = basic?.secret ?? form.get('client_secret')
  const client = await resolveClient(clientId)
  const { db } = services()
  if (!client || !(await clientSecretMatches(db, client.id, secret)))
    return fail('invalid_client', 'Unknown app or wrong secret.', 401)
  if (!isOurResource(form.get('resource')))
    return fail('invalid_target', 'Tokens here are only for this Octadash MCP server.')

  const grant = form.get('grant_type')
  if (grant === 'authorization_code') {
    const tokens = await redeemCode(db, {
      code: form.get('code') ?? '',
      clientId: client.id,
      redirectUri: form.get('redirect_uri') ?? '',
      verifier: form.get('code_verifier') ?? '',
    })
    return tokens
      ? issued(tokens)
      : fail('invalid_grant', 'The code is wrong, used, expired or not for this app.')
  }
  if (grant === 'refresh_token') {
    const tokens = await refreshTokens(db, {
      refreshToken: form.get('refresh_token') ?? '',
      clientId: client.id,
    })
    return tokens
      ? issued(tokens)
      : fail('invalid_grant', 'The app was disconnected or the refresh token expired.')
  }
  return fail('unsupported_grant_type', 'Use authorization_code or refresh_token.')
}

export const OPTIONS = preflight
