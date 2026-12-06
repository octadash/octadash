import { serveTool } from '@/server/api-http'
import { preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ tool: string }> }

/** A read-only tool, its arguments in the query. */
export async function GET(request: Request, { params }: Params) {
  return serveTool(request, (await params).tool)
}

/** Any tool, its arguments as a JSON body. */
export async function POST(request: Request, { params }: Params) {
  return serveTool(request, (await params).tool)
}

export const OPTIONS = preflight
