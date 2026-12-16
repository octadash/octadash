import { getTranslations } from 'next-intl/server'
import { requireGroup } from '@/server/group'
import { SeoView } from '@/views/seo'

export async function generateMetadata() {
  const t = await getTranslations('seo')
  return { title: `${t('title')} · Octadash` }
}

/** SEO of a group's products. */
export default async function GroupSeoPage({ params }: { params: Promise<{ group: string }> }) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <SeoView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/seo`}
      uptimePath={`/g/${group.slug}/uptime`}
    />
  )
}
