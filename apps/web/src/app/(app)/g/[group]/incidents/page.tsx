import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { requireGroup } from '@/server/group'
import { INCIDENTS_DEFAULT } from '@/server/incidents'
import { IncidentsView } from '@/views/incidents'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('incidents')
  return { title: `${t('title')} · Octadash` }
}

/** Incidents of a group's products, with MTTA and MTTR. */
export default async function GroupIncidentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <IncidentsView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/incidents`}
      choice={parseChoice(await searchParams, INCIDENTS_DEFAULT)}
      scope={{ kind: 'group', name: group.name }}
    />
  )
}
