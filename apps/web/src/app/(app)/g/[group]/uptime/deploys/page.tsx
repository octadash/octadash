import { requireGroup } from '@/server/group'
import { canManage } from '@/server/session'
import { DeployHealthView, deployHealthDays } from '@/views/deploy-health'

/** How the group's products ship: deploys, failures, rollbacks, emergencies after a deploy. */
export default async function GroupDeployHealthPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { group: slug } = await params
  const { days } = await searchParams
  const { org, group } = await requireGroup(slug)
  return (
    <DeployHealthView
      orgId={org.id}
      projectIds={group.project_ids}
      base={`/g/${group.slug}`}
      days={deployHealthDays(days)}
      title={group.name}
      manager={canManage(org.role)}
    />
  )
}
