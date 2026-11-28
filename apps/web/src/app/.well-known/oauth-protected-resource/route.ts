import { CORS, preflight, protectedResourceMetadata } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/** RFC 9728: the MCP server's protected resource metadata (root form). */
export function GET() {
  return Response.json(protectedResourceMetadata(), { headers: CORS })
}

export const OPTIONS = preflight
