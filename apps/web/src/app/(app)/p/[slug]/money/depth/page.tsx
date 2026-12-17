import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseMoneyState } from '@/lib/money'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { MoneyDepthView } from '@/views/money-depth'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('moneyDepth')
  return { title: `${t('title')} · Octadash` }
}

/** Money in depth of one product. */
export default async function ProductMoneyDepthPage({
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
  return (
    <MoneyDepthView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/money`}
      state={parseMoneyState(await searchParams)}
      product={{ name: project.name, slug: project.slug }}
    />
  )
}
