import { getTranslations } from 'next-intl/server'
import { requireGroup } from '@/server/group'
import { SecurityView } from '@/views/security'

export async function generateMetadata() {
  const t = await getTranslations('security')
  return { title: `${t('title')} · Octadash` }
}

/** Security of a group's products. */
export default async function GroupSecurityPage({
  params,
}: {
  params: Promise<{ group: string }>
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <SecurityView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/security`}
      uptimePath={`/g/${group.slug}/uptime`}
    />
  )
}
