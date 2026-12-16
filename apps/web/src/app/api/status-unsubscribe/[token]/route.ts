import { unsubscribeStatus } from '@octadash/db'
import { services } from '@/server/context'

/**
 * One-click unsubscribe (RFC 8058): mail apps POST here from the
 * `List-Unsubscribe` header. A GET (a person following the link) goes to the
 * page that asks first, since link scanners open links too.
 */
export async function POST(_: Request, { params }: { params: Promise<{ token: string }> }) {
  await unsubscribeStatus(services().db, (await params).token)
  return new Response(null, { status: 200 })
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return Response.redirect(
    new URL(`/status-subscription/${encodeURIComponent(token)}`, request.url),
    303,
  )
}
