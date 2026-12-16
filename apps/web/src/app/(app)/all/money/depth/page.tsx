import { getTranslations } from 'next-intl/server'
import { parseMoneyState } from '@/lib/money'
import { requireOrg } from '@/server/session'
import { MoneyDepthView } from '@/views/money-depth'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('moneyDepth')
  return { title: `${t('title')} · Octadash` }
}

/** Money in depth of every product. */
export default async function AllMoneyDepthPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  return (
    <MoneyDepthView
      orgId={org.id}
      projectIds={access}
      path="/all/money"
      state={parseMoneyState(await searchParams)}
    />
  )
}
