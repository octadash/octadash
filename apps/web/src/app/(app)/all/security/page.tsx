import { getTranslations } from 'next-intl/server'
import { requireOrg } from '@/server/session'
import { SecurityView } from '@/views/security'

export async function generateMetadata() {
  const t = await getTranslations('security')
  return { title: `${t('title')} · Octadash` }
}

/** Security of every product. */
export default async function AllSecurityPage() {
  const { org, access } = await requireOrg()
  return (
    <SecurityView
      orgId={org.id}
      projectIds={access}
      path="/all/security"
      uptimePath="/all/uptime"
    />
  )
}
