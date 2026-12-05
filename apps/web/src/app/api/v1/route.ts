import { serveOpenApi } from '@/server/api-http'
import { preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/** The OpenAPI description of the REST API: every MCP tool, over plain HTTP. */
export function GET() {
  return serveOpenApi()
}

export const OPTIONS = preflight
