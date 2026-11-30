import { getTranslations } from 'next-intl/server'
import { requireGroup } from '@/server/group'
import { ExpensesView, parseExpenseDialog } from '@/views/expenses'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('expenses')
  return { title: `${t('title')} · Octadash` }
}

/** Expenses that give a part to a group's products. */
export default async function GroupExpensesPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  const search = await searchParams
  return (
    <ExpensesView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/costs/expenses`}
      month={typeof search.month === 'string' ? search.month : null}
      dialog={parseExpenseDialog(search.dialog)}
      group={group.name}
    />
  )
}
