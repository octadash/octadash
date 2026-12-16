import { parseChoice } from '@/lib/period'
import { UPTIME_DEFAULT } from '@/lib/uptime-board'
import { canManage, requireOrg } from '@/server/session'
import { UptimeBoardView } from '@/views/uptime-board'

/** Uptime of every product: every monitor, problems first. */
export default async function AllUptimePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>
}) {
  const { org, access } = await requireOrg()
  const search = await searchParams
  return (
    <UptimeBoardView
      orgId={org.id}
      projectIds={access}
      base="/all"
      period={parseChoice(search, UPTIME_DEFAULT)}
      manager={canManage(org.role)}
    />
  )
}
