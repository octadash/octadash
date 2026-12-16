import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { INCIDENTS_DEFAULT } from '@/server/incidents'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { IncidentsView } from '@/views/incidents'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('incidents')
  return { title: `${t('title')} · Octadash` }
}

/** Incidents of one product, with MTTA and MTTR. */
export default async function ProductIncidentsPage({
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
    <IncidentsView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/incidents`}
      choice={parseChoice(await searchParams, INCIDENTS_DEFAULT)}
      scope={{ kind: 'product', name: project.name }}
    />
  )
}
