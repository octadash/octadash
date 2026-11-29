import { parseChoice } from '@/lib/period'
import { parseFilters, parseMetric, TRAFFIC_DEFAULT } from '@/lib/traffic'
import { requireGroup } from '@/server/group'
import { TrafficView } from '@/views/traffic'

type Search = Promise<{
  period?: string
  from?: string
  to?: string
  metric?: string
  f?: string | string[]
}>

/** Traffic of a group's products: the same page, filtered. */
export default async function GroupTrafficPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const search = await searchParams
  const { metric, f } = search
  const { org, group } = await requireGroup(slug)
  return (
    <TrafficView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/traffic`}
      scope={`g:${group.slug}`}
      period={parseChoice(search, TRAFFIC_DEFAULT)}
      metric={parseMetric(metric)}
      filters={parseFilters(f)}
      group={group.name}
    />
  )
}
