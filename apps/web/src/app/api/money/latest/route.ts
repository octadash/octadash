import { scopeProjects } from '@/server/logs'
import { loadLatestPayments } from '@/server/money'
import { sees, signedInOrg } from '@/server/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The newest payments of a scope (`all`, `g:<slug>`, `p:<slug>`), for the live list on Money. */
export async function GET(request: Request) {
  const signed = await signedInOrg('money')
  if (signed instanceof Response) return signed
  const { org, access } = signed
  const scope = new URL(request.url).searchParams.get('scope') ?? 'all'
  const projects = await scopeProjects(org.id, scope)
  if (!projects) return new Response(null, { status: 404 })
  const payments = await loadLatestPayments(
    org.id,
    projects.filter((p) => sees(access, p.id)),
  )
  return Response.json(payments.map((p) => ({ ...p, at: p.at.toISOString() })))
}
