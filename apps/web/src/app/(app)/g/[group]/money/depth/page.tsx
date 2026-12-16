import { getTranslations } from 'next-intl/server'
import { parseMoneyState } from '@/lib/money'
import { requireGroup } from '@/server/group'
import { MoneyDepthView } from '@/views/money-depth'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('moneyDepth')
  return { title: `${t('title')} · Octadash` }
}

/** Money in depth of a group's products. */
export default async function GroupMoneyDepthPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <MoneyDepthView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/money`}
      state={parseMoneyState(await searchParams)}
      group={group.name}
    />
  )
}
