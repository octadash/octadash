import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { ExpensesView, parseExpenseDialog } from '@/views/expenses'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('expenses')
  return { title: `${t('title')} · Octadash` }
}

/** Expenses that give one product a part. */
export default async function ProductExpensesPage({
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
    <ExpensesView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/costs/expenses`}
      month={typeof search.month === 'string' ? search.month : null}
      dialog={parseExpenseDialog(search.dialog)}
      product={{ id: project.id, name: project.name, slug: project.slug }}
    />
  )
}
