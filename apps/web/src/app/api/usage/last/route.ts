import { lastUsageEvent, listOrgSources } from '@octadash/db'
import { services } from '@/server/context'
import { sees, signedInOrg } from '@/server/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** The newest product event of one source: step 4 of Set up Product usage asks until one arrives. */
export async function GET(request: Request) {
  const signed = await signedInOrg('usage')
  if (signed instanceof Response) return signed
  const { org, access } = signed
  const id = new URL(request.url).searchParams.get('source') ?? ''
  const { db, clickhouse } = services()
  const source = (await listOrgSources(db, org.id)).find((s) => s.id === id)
  if (!source || !sees(access, source.project_id)) return new Response(null, { status: 404 })
  const last = await lastUsageEvent(clickhouse, org.id, source.project_id, source.id).catch(
    () => null,
  )
  return Response.json(last ? { at: last.at.toISOString(), event: last.event } : null, {
    headers: { 'cache-control': 'no-store' },
  })
}
