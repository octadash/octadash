import { getTranslations } from 'next-intl/server'
import { requireGroup } from '@/server/group'
import { QualityView } from '@/views/quality'

export async function generateMetadata() {
  const t = await getTranslations('quality')
  return { title: `${t('title')} · Octadash` }
}

/** Data quality of a group's products. */
export default async function GroupQualityPage({ params }: { params: Promise<{ group: string }> }) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <QualityView orgId={org.id} projectIds={group.project_ids} sourcesPath={`/g/${group.slug}`} />
  )
}
