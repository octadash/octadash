import { notFound } from 'next/navigation'
import { parseChoice } from '@/lib/period'
import { parseFilters, parseMetric, TRAFFIC_DEFAULT } from '@/lib/traffic'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { TrafficView } from '@/views/traffic'

type Search = Promise<{
  period?: string
  from?: string
  to?: string
  metric?: string
  f?: string | string[]
}>

/** Traffic of one product; before any source sends page views, the way to set it up. */
export default async function ProductTrafficPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Search
}) {
  const { slug } = await params
  const search = await searchParams
  const { metric, f } = search
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <TrafficView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/traffic`}
      scope={`p:${project.slug}`}
      period={parseChoice(search, TRAFFIC_DEFAULT)}
      metric={parseMetric(metric)}
      filters={parseFilters(f)}
      product={{ id: project.id, name: project.name, slug: project.slug }}
    />
  )
}
