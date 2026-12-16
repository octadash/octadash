import { canManage, requireOrg } from '@/server/session'
import { DeployHealthView, deployHealthDays } from '@/views/deploy-health'

/** How every product ships: deploys, failures, rollbacks, emergencies after a deploy. */
export default async function AllDeployHealthPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>
}) {
  const { org, access } = await requireOrg()
  const { days } = await searchParams
  return (
    <DeployHealthView
      orgId={org.id}
      projectIds={access}
      base="/all"
      days={deployHealthDays(days)}
      manager={canManage(org.role)}
    />
  )
}
