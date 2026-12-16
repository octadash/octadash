import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseUsageEventState } from '@/lib/usage-event'
import { requireOrg } from '@/server/session'
import { UsageEventView } from '@/views/usage-event'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata({ searchParams }: { searchParams: Search }) {
  const t = await getTranslations('usageArea')
  const { name } = parseUsageEventState(await searchParams)
  return { title: `${name ? `${name} · ` : ''}${t('title')} · Octadash` }
}

/** One event across every product, filtered and split by a property. */
export default async function AllUsageEventPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  const state = parseUsageEventState(await searchParams)
  if (!state.name) redirect('/all/usage')
  return <UsageEventView orgId={org.id} projectIds={access} usagePath="/all/usage" state={state} />
}
