import type { Metadata } from 'next'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { CostConnectForm } from '@/components/cost-connect-form'
import { costConnectProps } from '@/server/connection-setup'
import { requireManager } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('accounts.connect')
  return { title: t('title') }
}

/**
 * Connect a cost account for the whole organization: a provider read with a
 * key, or a fixed bill. No product is asked: the account's own page comes
 * next, with every project or key and the product that takes it.
 */
export default async function ConnectAccountPage() {
  const { org } = await requireManager()
  const t = await getTranslations('accounts')
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link href="/settings/integrations" className="text-brand underline underline-offset-4">
          {t('integrations')}
        </Link>{' '}
        / {t('connect.title')}
      </nav>
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">{t('connect.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('connect.intro')}</p>
      </div>
      <CostConnectForm {...(await costConnectProps(org.id))} />
    </div>
  )
}
