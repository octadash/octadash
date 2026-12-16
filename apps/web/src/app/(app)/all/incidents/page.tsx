import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { INCIDENTS_DEFAULT } from '@/server/incidents'
import { requireOrg } from '@/server/session'
import { IncidentsView } from '@/views/incidents'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('incidents')
  return { title: `${t('title')} · Octadash` }
}

/** Incidents of every product, with MTTA and MTTR. */
export default async function AllIncidentsPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  return (
    <IncidentsView
      orgId={org.id}
      projectIds={access}
      path="/all/incidents"
      choice={parseChoice(await searchParams, INCIDENTS_DEFAULT)}
      scope={{ kind: 'all' }}
    />
  )
}
