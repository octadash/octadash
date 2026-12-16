import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { SecurityView } from '@/views/security'

export async function generateMetadata() {
  const t = await getTranslations('security')
  return { title: `${t('title')} · Octadash` }
}

/** Security of one product: what the daily checks found on its sites, APIs and domains. */
export default async function ProductSecurityPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <SecurityView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/security`}
      uptimePath={`/p/${project.slug}/uptime`}
    />
  )
}
