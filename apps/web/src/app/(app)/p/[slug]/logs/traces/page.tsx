import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { parseTracesState, TRACES_DEFAULT } from '@/lib/traces'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { TracesView } from '@/views/traces'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('tracesArea')
  return { title: `${t('title')} · Octadash` }
}

/** Traces of one product: its endpoints and its slowest requests. */
export default async function ProductTracesPage({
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
    <TracesView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      choice={parseChoice(search, TRACES_DEFAULT)}
      state={parseTracesState(search)}
    />
  )
}
