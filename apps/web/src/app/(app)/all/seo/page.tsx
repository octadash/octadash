import { getTranslations } from 'next-intl/server'
import { requireOrg } from '@/server/session'
import { SeoView } from '@/views/seo'

export async function generateMetadata() {
  const t = await getTranslations('seo')
  return { title: `${t('title')} · Octadash` }
}

/** SEO of every product. */
export default async function AllSeoPage() {
  const { org, access } = await requireOrg()
  return <SeoView orgId={org.id} projectIds={access} path="/all/seo" uptimePath="/all/uptime" />
}
