import { CORS, preflight, protectedResourceMetadata } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/**
 * RFC 9728 with the resource's path appended (/.well-known/oauth-protected-
 * resource/api/mcp), where MCP apps look first.
 */
export function GET() {
  return Response.json(protectedResourceMetadata(), { headers: CORS })
}

export const OPTIONS = preflight
