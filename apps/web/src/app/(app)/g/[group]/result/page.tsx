import { getTranslations } from 'next-intl/server'
import { requireGroup } from '@/server/group'
import { parseBasis, ResultView } from '@/views/result'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('result')
  return { title: `${t('title')} · Octadash` }
}

/** Result of a group's products. */
export default async function GroupResultPage({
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
    <ResultView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/result`}
      month={typeof search.month === 'string' ? search.month : null}
      basis={parseBasis(search.basis)}
      dialog={typeof search.dialog === 'string' ? search.dialog : null}
      group={group.name}
    />
  )
}
