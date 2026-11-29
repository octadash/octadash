import type { Metadata } from 'next'
import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { CostConnectForm } from '@/components/cost-connect-form'
import { MoneyConnectForm } from '@/components/money-connect-form'
import { costConnectProps, moneyConnectProps } from '@/server/connection-setup'
import { requireManager } from '@/server/session'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('accounts.connect')
  return { title: t('title') }
}

/**
 * Connect an account for the whole organization: a cost provider read with
 * a key, a fixed bill, or (`?area=money`) a payment gateway. No product is
 * asked: the account's own page comes next, with every project, key or rule
 * and the product that takes it.
 */
export default async function ConnectAccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org } = await requireManager()
  const money = (await searchParams).area === 'money'
  const t = await getTranslations('accounts')
  const title = money ? t('connect.moneyTitle') : t('connect.title')
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link href="/settings/integrations" className="text-brand underline underline-offset-4">
          {t('integrations')}
        </Link>{' '}
        / {title}
      </nav>
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">
          {money ? t('connect.moneyIntro') : t('connect.intro')}
        </p>
      </div>
      {money ? (
        <MoneyConnectForm {...(await moneyConnectProps())} />
      ) : (
        <CostConnectForm {...(await costConnectProps(org.id))} />
      )}
    </div>
  )
}
