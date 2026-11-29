import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseUsageEventState } from '@/lib/usage-event'
import { requireGroup } from '@/server/group'
import { UsageEventView } from '@/views/usage-event'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata({ searchParams }: { searchParams: Search }) {
  const t = await getTranslations('usageArea')
  const { name } = parseUsageEventState(await searchParams)
  return { title: `${name ? `${name} · ` : ''}${t('title')} · Octadash` }
}

/** One event across a group's products, filtered and split by a property. */
export default async function GroupUsageEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  const state = parseUsageEventState(await searchParams)
  if (!state.name) redirect(`/g/${group.slug}/usage`)
  return (
    <UsageEventView
      orgId={org.id}
      projectIds={group.project_ids}
      usagePath={`/g/${group.slug}/usage`}
      state={state}
      group={group.name}
    />
  )
}
