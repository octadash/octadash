import { getProjectBySlug } from '@octadash/db'
import { notFound } from 'next/navigation'
import { parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { STORE_DEFAULT, STORE_PRESETS, StoreView } from '@/views/store'

type Search = Promise<{ period?: string; from?: string; to?: string }>

/** A product's App Store: the store funnel, where downloads come from, and how the app is used. */
export default async function ProductStorePage({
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
    <StoreView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      choice={parseChoice(search, STORE_DEFAULT, STORE_PRESETS)}
    />
  )
}
