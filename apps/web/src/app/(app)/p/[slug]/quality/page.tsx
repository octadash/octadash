import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { QualityView } from '@/views/quality'

export async function generateMetadata() {
  const t = await getTranslations('quality')
  return { title: `${t('title')} · Octadash` }
}

/** Data quality of one product: whether what it sends can be trusted. */
export default async function ProductQualityPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <QualityView
      orgId={org.id}
      projectIds={[project.id]}
      sourcesPath={`/p/${project.slug}/settings/sources`}
    />
  )
}
