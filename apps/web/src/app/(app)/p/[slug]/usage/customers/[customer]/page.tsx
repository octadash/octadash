import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseCustomersState } from '@/lib/customers'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { CustomerView } from '@/views/customers'

type Params = Promise<{ slug: string; customer: string }>
type Search = Promise<Record<string, string | string[] | undefined>>

const idOf = (raw: string) => {
  try {
    return decodeURIComponent(raw).trim().slice(0, 200)
  } catch {
    return ''
  }
}

export async function generateMetadata({ params }: { params: Params }) {
  const t = await getTranslations('customers')
  return { title: `${idOf((await params).customer)} · ${t('title')} · Octadash` }
}

/** One account (customer) of one product. */
export default async function ProductCustomerPage({
  params,
  searchParams,
}: {
  params: Params
  searchParams: Search
}) {
  const { slug, customer } = await params
  const id = idOf(customer)
  if (!id) notFound()
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  return (
    <CustomerView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      account={id}
      state={parseCustomersState(await searchParams)}
    />
  )
}
