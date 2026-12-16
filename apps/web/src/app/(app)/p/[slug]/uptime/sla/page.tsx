import { notFound } from 'next/navigation'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { SlaReportView } from '@/views/sla-report'

/** Service levels of one product for a month. */
export default async function ProductSlaPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ month?: string }>
}) {
  const { slug } = await params
  const { month } = await searchParams
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <SlaReportView
      orgId={org.id}
      projectIds={[project.id]}
      base={`/p/${project.slug}`}
      month={month}
      manager={canManage(org.role)}
    />
  )
}
