import { canManage, requireOrg } from '@/server/session'
import { SlaReportView } from '@/views/sla-report'

/** Service levels of every product for a month. */
export default async function AllSlaPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>
}) {
  const { org, access } = await requireOrg()
  const { month } = await searchParams
  return (
    <SlaReportView
      orgId={org.id}
      projectIds={access}
      base="/all"
      month={month}
      manager={canManage(org.role)}
    />
  )
}
