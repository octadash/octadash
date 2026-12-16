import { parseChoice } from '@/lib/period'
import { parseFilters, parseMetric, TRAFFIC_DEFAULT } from '@/lib/traffic'
import { requireOrg } from '@/server/session'
import { TrafficView } from '@/views/traffic'

type Search = Promise<{
  period?: string
  from?: string
  to?: string
  metric?: string
  f?: string | string[]
}>

/** Traffic of every product. */
export default async function AllTrafficPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  const search = await searchParams
  const { metric, f } = search
  return (
    <TrafficView
      orgId={org.id}
      projectIds={access}
      path="/all/traffic"
      scope="all"
      period={parseChoice(search, TRAFFIC_DEFAULT)}
      metric={parseMetric(metric)}
      filters={parseFilters(f)}
    />
  )
}
