import { getTranslations } from 'next-intl/server'
import { requireOrg } from '@/server/session'
import { ExpensesView, parseExpenseDialog } from '@/views/expenses'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('expenses')
  return { title: `${t('title')} · Octadash` }
}

/** Expenses of every product and the organization's own. */
export default async function AllExpensesPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  const search = await searchParams
  return (
    <ExpensesView
      orgId={org.id}
      projectIds={access}
      path="/all/costs/expenses"
      month={typeof search.month === 'string' ? search.month : null}
      dialog={parseExpenseDialog(search.dialog)}
    />
  )
}
