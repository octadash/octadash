import { notFound } from 'next/navigation'
import { parseChoice } from '@/lib/period'
import { UPTIME_DEFAULT } from '@/lib/uptime-board'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { UptimeBoardView } from '@/views/uptime-board'

/** Uptime of one product: the board of every product, filtered to it, its monitors open. */
export default async function ProductUptimePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ period?: string; from?: string; to?: string }>
}) {
  const { slug } = await params
  const search = await searchParams
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <UptimeBoardView
      orgId={org.id}
      projectIds={[project.id]}
      base={`/p/${project.slug}`}
      period={parseChoice(search, UPTIME_DEFAULT)}
      manager={canManage(org.role)}
      single={{ slug: project.slug }}
    />
  )
}
