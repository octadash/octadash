import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseCustomersState } from '@/lib/customers'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { CustomersView } from '@/views/customers'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('customers')
  return { title: `${t('title')} · Octadash` }
}

/** The accounts (customers) of one product. */
export default async function ProductCustomersPage({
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
  return (
    <CustomersView
      orgId={org.id}
      product={{ id: project.id, name: project.name, slug: project.slug }}
      state={parseCustomersState(await searchParams)}
    />
  )
}
