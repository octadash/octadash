import { lastError, listOrgSources } from '@octadash/db'
import { services } from '@/server/context'
import { sees, signedInOrg } from '@/server/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The newest error of one source: step 3 of Set up Errors asks until one arrives. */
export async function GET(request: Request) {
  const signed = await signedInOrg('errors')
  if (signed instanceof Response) return signed
  const { org, access } = signed
  const id = new URL(request.url).searchParams.get('source') ?? ''
  const { db, clickhouse } = services()
  const source = (await listOrgSources(db, org.id)).find((s) => s.id === id)
  if (!source || !sees(access, source.project_id)) return new Response(null, { status: 404 })
  const last = await lastError(clickhouse, org.id, source.project_id, source.id).catch(() => null)
  return Response.json(
    last
      ? { at: last.at.toISOString(), type: last.type, value: last.value, issue: last.issueId }
      : null,
    { headers: { 'cache-control': 'no-store' } },
  )
}
