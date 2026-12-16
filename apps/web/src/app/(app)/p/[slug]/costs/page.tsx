import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseCostsState } from '@/lib/costs'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { CostsView } from '@/views/costs'
import { ProductCostDialogs, parseCostDialog } from '@/views/product-cost-dialogs'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('costsArea')
  return { title: `${t('title')} · Octadash` }
}

/**
 * Costs of one product: where each number comes from, and the dialogs to
 * add a cost, pick its part of an account or set its budget (`?dialog=`).
 */
export default async function ProductCostsPage({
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
  const product = { id: project.id, name: project.name, slug: project.slug }
  return (
    <>
      <CostsView
        orgId={org.id}
        projectIds={[project.id]}
        path={`/p/${project.slug}/costs`}
        state={parseCostsState(search)}
        product={product}
      />
      <ProductCostDialogs project={product} dialog={parseCostDialog(search.dialog)} />
    </>
  )
}
