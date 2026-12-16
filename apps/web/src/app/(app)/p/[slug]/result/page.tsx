import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { parseBasis, ResultView } from '@/views/result'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('result')
  return { title: `${t('title')} · Octadash` }
}

/** Result of one product: what it earned, less fees, tax and its costs. */
export default async function ProductResultPage({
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
    <ResultView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/result`}
      month={typeof search.month === 'string' ? search.month : null}
      basis={parseBasis(search.basis)}
      dialog={typeof search.dialog === 'string' ? search.dialog : null}
      product={{ id: project.id, name: project.name, slug: project.slug }}
    />
  )
}
