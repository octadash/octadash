import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { canManage, requireOrg } from '@/server/session'
import { EMAIL_DEFAULT, EmailView } from '@/views/email'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('email')
  return { title: `${t('title')} · Octadash` }
}

/** E-mail of every product the person sees. */
export default async function AllEmailPage({ searchParams }: { searchParams: Search }) {
  const { org, access } = await requireOrg()
  return (
    <EmailView
      orgId={org.id}
      projectIds={access}
      path="/all/email"
      choice={parseChoice(await searchParams, EMAIL_DEFAULT)}
      scope={{ kind: 'all' }}
      manager={canManage(org.role)}
    />
  )
}
