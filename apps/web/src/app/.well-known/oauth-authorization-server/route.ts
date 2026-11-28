import { authorizationServerMetadata, CORS, preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/** RFC 8414: the panel as the MCP server's authorization server. */
export function GET() {
  return Response.json(authorizationServerMetadata(), { headers: CORS })
}

export const OPTIONS = preflight
