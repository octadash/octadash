import { getProjectBySlug } from '@octadash/db'
import { notFound } from 'next/navigation'
import { parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { PLAY_DEFAULT, PLAY_PRESETS, PlayView } from '@/views/play'

type Search = Promise<{ period?: string; from?: string; to?: string }>

/** A product's Google Play: the store listing funnel, installs, vitals, ratings and reviews. */
export default async function ProductPlayPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Search
}) {
  const { slug } = await params
  const search = await searchParams
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <PlayView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      choice={parseChoice(search, PLAY_DEFAULT, PLAY_PRESETS)}
    />
  )
}
