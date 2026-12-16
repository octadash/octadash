import { requireGroup } from '@/server/group'
import { canManage } from '@/server/session'
import { SlaReportView } from '@/views/sla-report'

/** Service levels of the group's products for a month. */
export default async function GroupSlaPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Promise<{ month?: string }>
}) {
  const { group: slug } = await params
  const { month } = await searchParams
  const { org, group } = await requireGroup(slug)
  return (
    <SlaReportView
      orgId={org.id}
      projectIds={group.project_ids}
      base={`/g/${group.slug}`}
      month={month}
      title={group.name}
      manager={canManage(org.role)}
    />
  )
}
