import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { requireGroup } from '@/server/group'
import { canManage } from '@/server/session'
import { EMAIL_DEFAULT, EmailView } from '@/views/email'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('email')
  return { title: `${t('title')} · Octadash` }
}

/** E-mail of a group's products. */
export default async function GroupEmailPage({
  params,
  searchParams,
}: {
  params: Promise<{ group: string }>
  searchParams: Search
}) {
  const { group: slug } = await params
  const { org, group } = await requireGroup(slug)
  return (
    <EmailView
      orgId={org.id}
      projectIds={group.project_ids}
      path={`/g/${group.slug}/email`}
      choice={parseChoice(await searchParams, EMAIL_DEFAULT)}
      scope={{ kind: 'group', name: group.name }}
      manager={canManage(org.role)}
    />
  )
}
