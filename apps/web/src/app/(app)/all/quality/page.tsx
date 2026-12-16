import { getTranslations } from 'next-intl/server'
import { requireOrg } from '@/server/session'
import { QualityView } from '@/views/quality'

export async function generateMetadata() {
  const t = await getTranslations('quality')
  return { title: `${t('title')} · Octadash` }
}

/** Data quality of every product. */
export default async function AllQualityPage() {
  const { org, access } = await requireOrg()
  return <QualityView orgId={org.id} projectIds={access} sourcesPath="/all" />
}
