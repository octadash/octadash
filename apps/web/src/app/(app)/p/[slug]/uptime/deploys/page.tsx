import { notFound } from 'next/navigation'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { DeployHealthView, deployHealthDays } from '@/views/deploy-health'

/** How one product ships: deploys, failures, rollbacks, emergencies after a deploy. */
export default async function ProductDeployHealthPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { slug } = await params
  const { days } = await searchParams
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <DeployHealthView
      orgId={org.id}
      projectIds={[project.id]}
      base={`/p/${project.slug}`}
      days={deployHealthDays(days)}
      manager={canManage(org.role)}
    />
  )
}
