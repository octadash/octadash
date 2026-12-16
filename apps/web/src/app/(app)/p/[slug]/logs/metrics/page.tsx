import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseMetricsState } from '@/lib/metric-alerts'
import { parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { MetricsView } from '@/views/metrics'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('metricsArea')
  return { title: `${t('title')} · Octadash` }
}

/** OpenTelemetry metrics of one product, with its metric alerts. */
export default async function ProductMetricsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Search
}) {
  const { slug } = await params
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  const search = await searchParams
  return (
    <MetricsView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      choice={parseChoice(search, '24h')}
      state={parseMetricsState(search)}
      canManage={canManage(org.role)}
    />
  )
}
