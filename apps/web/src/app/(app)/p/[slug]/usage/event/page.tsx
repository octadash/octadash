import { notFound, redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseUsageEventState } from '@/lib/usage-event'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { UsageEventView } from '@/views/usage-event'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata({ searchParams }: { searchParams: Search }) {
  const t = await getTranslations('usageArea')
  const { name } = parseUsageEventState(await searchParams)
  return { title: `${name ? `${name} · ` : ''}${t('title')} · Octadash` }
}

/** One event of one product, filtered and split by a property. */
export default async function ProductUsageEventPage({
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
  const state = parseUsageEventState(await searchParams)
  if (!state.name) redirect(`/p/${project.slug}/usage`)
  return (
    <UsageEventView
      orgId={org.id}
      projectIds={[project.id]}
      usagePath={`/p/${project.slug}/usage`}
      state={state}
      product={{ name: project.name, slug: project.slug }}
    />
  )
}
