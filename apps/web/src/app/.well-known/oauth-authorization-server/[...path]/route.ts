import { authorizationServerMetadata, CORS, preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/** The same metadata for apps that append the resource's path. */
export function GET() {
  return Response.json(authorizationServerMetadata(), { headers: CORS })
}

export const OPTIONS = preflight
