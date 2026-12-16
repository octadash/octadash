import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { SeoView } from '@/views/seo'

export async function generateMetadata() {
  const t = await getTranslations('seo')
  return { title: `${t('title')} · Octadash` }
}

/** SEO of one product: what the daily checks found on its pages, and visits from search. */
export default async function ProductSeoPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <SeoView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/seo`}
      uptimePath={`/p/${project.slug}/uptime`}
    />
  )
}
