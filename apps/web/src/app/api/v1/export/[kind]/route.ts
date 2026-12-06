import { serveExport } from '@/server/api-http'
import { preflight } from '@/server/oauth'

export const dynamic = 'force-dynamic'

/** Raw rows of one kind for one period, as CSV or NDJSON. */
export async function GET(request: Request, { params }: { params: Promise<{ kind: string }> }) {
  return serveExport(request, (await params).kind)
}

export const OPTIONS = preflight
