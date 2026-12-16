import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { parseChoice } from '@/lib/period'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'
import { EMAIL_DEFAULT, EmailView } from '@/views/email'

type Search = Promise<Record<string, string | string[] | undefined>>

export async function generateMetadata() {
  const t = await getTranslations('email')
  return { title: `${t('title')} · Octadash` }
}

/** E-mail of one product: what its senders sent and what came back. */
export default async function ProductEmailPage({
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
    <EmailView
      orgId={org.id}
      projectIds={[project.id]}
      path={`/p/${project.slug}/email`}
      choice={parseChoice(await searchParams, EMAIL_DEFAULT)}
      scope={{ kind: 'product', name: project.name }}
      manager={canManage(org.role)}
    />
  )
}
