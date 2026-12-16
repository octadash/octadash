import { getTranslations } from 'next-intl/server'
import { FirstProduct } from '@/components/first-product'
import { GetStarted } from '@/components/get-started'
import { TvButton } from '@/components/tv-button'
import { OVERVIEW_DEFAULT, parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { loadGetStarted } from '@/server/get-started'
import { loadOverview } from '@/server/overview'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'
import { OverviewView } from '@/views/overview'

/** Overview of every product; with none yet, the first product's form in its place. */
export default async function AllPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>
}) {
  const { org, access } = await requireOrg()
  const [projects, t, search, getStarted] = await Promise.all([
    listProjects(services().db, org.id),
    getTranslations(),
    searchParams,
    loadGetStarted(org),
  ])

  if (projects.length === 0) {
    return <FirstProduct orgName={org.name} canCreate={canManage(org.role)} />
  }

  const overview = await loadOverview(
    org.id,
    projects,
    parseChoice(search, OVERVIEW_DEFAULT),
    new Date(),
    { everyProduct: access === null },
  )
  return (
    <OverviewView
      title={t('areas.overview.name')}
      base="/all"
      overview={overview}
      action={<TvButton scope="all" />}
      top={getStarted && <GetStarted data={getStarted} />}
    />
  )
}
