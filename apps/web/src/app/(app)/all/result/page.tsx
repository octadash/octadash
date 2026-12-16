import { getTranslations } from 'next-intl/server'
import { requireOrg } from '@/server/session'
import { parseBasis, ResultView } from '@/views/result'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('result')
  return { title: `${t('title')} · Octadash` }
}

/** Result of every product, and the organization's general expenses. */
export default async function AllResultPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  const search = await searchParams
  return (
    <ResultView
      orgId={org.id}
      projectIds={access}
      path="/all/result"
      month={typeof search.month === 'string' ? search.month : null}
      basis={parseBasis(search.basis)}
      dialog={typeof search.dialog === 'string' ? search.dialog : null}
    />
  )
}
