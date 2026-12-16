import { OCTADASH_VERSION } from '@octadash/core'
import { findApiToken, isOrgManager } from '@octadash/db'
import { handleMcp, RPC } from '@/lib/mcp'
import { services } from '@/server/context'
import { instructionsFor, toolsFor } from '@/server/mcp-tools'
import { CORS, resourceMetadataUrl } from '@/server/oauth'
import { mustTurnOnTwoStep } from '@/server/two-step'

/**
 * No token, or one revoked or past its hour: the header tells the app where
 * to sign in (RFC 9728), so it opens Octadash's approval screen by itself.
 */
function unauthorized() {
  return Response.json(
    {
      error:
        'Sign in to Octadash: connect with the address alone and approve the app, or send a token from Settings > AI apps as Authorization: Bearer oct_...',
    },
    {
      status: 401,
      headers: {
        ...CORS,
        'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl()}"`,
      },
    },
  )
}

/**
 * Octadash's MCP server (Streamable HTTP, JSON answers, no session): an AI
 * assistant reads uptime, emergencies, traffic and logs with an organization's
 * token; it sees only the tools the token's scopes allow. The token comes in
 * the Authorization header only: from the sign-in (OAuth) or a manual token.
 */
export async function serveMcp(request: Request) {
  const header = request.headers.get('authorization') ?? ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const { db } = services()
  const found = token ? await findApiToken(db, token) : null
  // A token acts for whoever made it: it stops when they leave or stop managing,
  // and while the organization requires two-step sign-in they have not turned on.
  if (
    !found?.createdBy ||
    !(await isOrgManager(db, found.orgId, found.createdBy)) ||
    (await mustTurnOnTwoStep(found.orgId, found.createdBy))
  )
    return unauthorized()

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: RPC.parse, message: 'Invalid JSON' } },
      { status: 400, headers: CORS },
    )
  }
  const messages = Array.isArray(body) ? body : [body]
  const tools = toolsFor(found.scopes)
  const server = {
    name: 'octadash',
    version: OCTADASH_VERSION,
    instructions: instructionsFor(found.scopes),
  }
  const ctx = {
    orgId: found.orgId,
    userId: found.createdBy,
    scopes: found.scopes,
    tokenId: found.tokenId,
    via: 'mcp' as const,
  }
  // One at a time: a batch that creates a product, then its source, keeps its order.
  const answers = []
  for (const m of messages) {
    const answer = await handleMcp(m, tools, ctx, server)
    if (answer !== null) answers.push(answer)
  }
  // Only notifications: accepted, nothing to say.
  if (answers.length === 0) return new Response(null, { status: 202, headers: CORS })
  return Response.json(Array.isArray(body) ? answers : answers[0], { headers: CORS })
}
