import { CircleCheckIcon, LoaderCircleIcon, TriangleAlertIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import {
  AccountBillDialog,
  AccountKeyDialog,
  RemoveAccountDialog,
  RenameAccountDialog,
} from '@/components/account-dialogs'
import { AccountPartsForm } from '@/components/account-parts-form'
import { Badge } from '@/components/ui/badge'
import { digitsOf, formatMoney } from '@/lib/money'
import { type Amounts, loadAccountParts } from '@/server/accounts'
import { costTagLabel } from '@/server/connection-setup'
import { services } from '@/server/context'
import { deployConnection } from '@/server/deploys'
import { emailConnection } from '@/server/email'
import { infraConnection } from '@/server/infra'
import { playConnection } from '@/server/play'
import { searchConsoleConnection } from '@/server/search-console'
import { canManage, requireWholeOrg } from '@/server/session'
import { storeConnection } from '@/server/stores'
import { DeployConnectionView } from '@/views/deploy-connection'
import { EmailConnectionView } from '@/views/email-connection'
import { InfraConnectionView } from '@/views/infra-connection'
import { MoneyAccountSection } from '@/views/money-account'
import { PlayConnectionView } from '@/views/play-connection'
import { SearchConsoleConnectionView } from '@/views/search-console-connection'
import { StoreConnectionView } from '@/views/store-connection'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('accounts')
  return { title: t('pageTitle') }
}

/**
 * One account of the organization: its key and state, every project or key
 * the provider shows with this month's spend and the product that takes it,
 * and who shares the rest. Products set the same parts from their own Costs
 * page; this page sets all of them at once.
 */
export default async function AccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { id } = await params
  const search = await searchParams
  const { org } = await requireWholeOrg()
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  // A hosting platform (Coolify) has its own page: what it runs and whose each item is.
  const platform = await infraConnection(org.id, id)
  if (platform) return <InfraConnectionView org={org} connection={platform} />
  // A GitHub or Vercel webhook: its address, secret and what it deploys.
  const deploys = await deployConnection(org.id, id)
  if (deploys) return <DeployConnectionView org={org} connection={deploys} />
  // A Resend, Postmark or Amazon SES webhook: its address, proof and senders.
  const email = await emailConnection(org.id, id)
  if (email) return <EmailConnectionView org={org} connection={email} />
  // An app store account (App Store Connect): its apps and whose each one is.
  const store = await storeConnection(org.id, id)
  if (store) return <StoreConnectionView org={org} connection={store} />
  // A Google Play account: its service account, bucket, apps and whose each one is.
  const play = await playConnection(org.id, id)
  if (play) return <PlayConnectionView org={org} connection={play} />
  // A Search Console account: its service account, sites and whose each one is.
  const searchAccount = await searchConsoleConnection(org.id, id)
  if (searchAccount) return <SearchConsoleConnectionView org={org} connection={searchAccount} />
  const [account, t, locale, format] = await Promise.all([
    loadAccountParts(org.id, id),
    getTranslations('accounts'),
    getLocale(),
    getFormatter(),
  ])
  if (!account) notFound()
  const manager = canManage(org.role)
  const { connection, provider, gateway } = account
  const money = (list: Amounts) =>
    list.map((a) => formatMoney(a.amount, a.currency, locale)).join(' + ')
  const nameOf = new Map(account.products.map((p) => [p.id, p]))
  const served = [
    ...new Set([
      ...account.rows.flatMap((r) => (r.owner ? [r.owner] : [])),
      ...account.restProducts.map((r) => r.projectId),
      ...account.moneyRules.map((r) => r.projectId),
    ]),
  ].flatMap((pid) => nameOf.get(pid) ?? [])
  const kind = provider?.name ?? gateway?.name ?? t('fixed')
  const monthText = format.dateTimeRange(
    new Date(`${account.month.from}T12:00:00Z`),
    new Date(`${account.month.to}T12:00:00Z`),
    { day: 'numeric', month: 'short', timeZone: 'UTC' },
  )

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <nav aria-label={t('trail')} className="text-sm text-muted-foreground">
        <Link href="/settings/integrations" className="text-brand underline underline-offset-4">
          {t('integrations')}
        </Link>{' '}
        / {account.label}
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-2xl flex-col gap-1.5">
          <h1 className="flex flex-wrap items-center gap-2 font-display text-2xl font-semibold">
            {connection.name}
            {connection.name !== kind && <Badge variant="secondary">{kind}</Badge>}
          </h1>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            {connection.key_hint && (
              <span className="font-mono text-xs">
                {t('keyHint', { hint: connection.key_hint })}
              </span>
            )}
            {account.group === 'fixed' && account.bill ? (
              <span>
                {t(`billPer.${account.bill.every}`, {
                  amount: formatMoney(account.bill.amount, account.bill.currency, locale),
                })}
              </span>
            ) : account.group === 'money' &&
              account.moneyRules.length === 0 ? null : connection.status === 'failing' ? (
              <span className="inline-flex items-start gap-1.5">
                <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-error" />
                <span>
                  <span className="font-medium text-error">{t('state.failing')}</span>{' '}
                  <span className="wrap-anywhere">{connection.last_error}</span>
                </span>
              </span>
            ) : connection.status === 'importing' ? (
              <span className="inline-flex items-center gap-1.5">
                <LoaderCircleIcon aria-hidden className="size-4" />
                {t('state.importing')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <CircleCheckIcon aria-hidden className="size-4 text-ok" />
                {connection.synced_at
                  ? t('state.ok', { time: format.relativeTime(connection.synced_at, new Date()) })
                  : t('state.waiting')}
                {provider && ` · ${t(provider.every <= 60 ? 'hourly' : 'daily')}`}
              </span>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {served.length === 0
              ? t('servesNone')
              : t('serves', {
                  products: format.list(
                    served.map((p) => p.name),
                    { type: 'conjunction' },
                  ),
                })}
          </p>
        </div>
        {manager && (
          <div className="flex flex-wrap gap-2">
            <RenameAccountDialog connectionId={connection.id} name={connection.name} />
            {provider && (
              <AccountKeyDialog
                connectionId={connection.id}
                provider={provider.name}
                placeholder={provider.keyPlaceholder}
                help={locale === 'pt-BR' ? provider.keyHelp['pt-BR'] : provider.keyHelp.en}
              />
            )}
            {account.group === 'fixed' && account.bill && (
              <AccountBillDialog
                connectionId={connection.id}
                bill={{
                  name: connection.name,
                  amount: String(account.bill.amount / 10 ** digitsOf(account.bill.currency)),
                  currency: account.bill.currency,
                  every: account.bill.every,
                  startsOn: account.bill.startsOn,
                }}
              />
            )}
            <RemoveAccountDialog
              connectionId={connection.id}
              name={connection.name}
              money={account.group === 'money'}
              products={format.list(
                served.map((p) => p.name),
                { type: 'conjunction' },
              )}
            />
          </div>
        )}
      </div>

      {account.group === 'money' && gateway ? (
        <MoneyAccountSection
          connection={connection}
          gateway={{
            id: gateway.id,
            name: gateway.name,
            hasProducts: gateway.hasProducts,
            hasApps: Boolean(gateway.apps),
          }}
          rules={account.moneyRules}
          products={account.products}
          manager={manager}
          hooksUrl={`${services().env.OCTADASH_URL.replace(/\/$/, '')}/hooks`}
          search={search}
        />
      ) : manager ? (
        <>
          {provider && (
            <p className="text-sm text-muted-foreground">
              {t('spendNote', { month: monthText })}
              {!account.listed && ` ${t('notListed')}`}
            </p>
          )}
          <AccountPartsForm
            connectionId={connection.id}
            rows={account.rows.map((r) => ({
              id: r.id,
              name: r.name,
              parent: r.parent,
              spend: r.spend.length > 0 ? money(r.spend) : '',
              owner: r.owner,
              gone: r.gone,
              suggestion: r.suggestion,
            }))}
            products={account.products.map((p) => ({ id: p.id, name: p.name }))}
            restProducts={account.restProducts}
            split={account.split}
            rest={account.rest.length > 0 ? money(account.rest) : ''}
            tagName={provider ? costTagLabel(provider, locale) : null}
            bill={account.group === 'fixed'}
          />
        </>
      ) : (
        <ReadOnlyParts
          rows={account.rows.map((r) => ({
            name: r.name,
            parent: r.parent,
            spend: r.spend.length > 0 ? money(r.spend) : '',
            product: nameOf.get(r.owner ?? r.inherited ?? '')?.name ?? '',
          }))}
          labels={{ none: t('parts.noProduct'), title: t('parts.title') }}
        />
      )}
    </div>
  )
}

/** What a member who cannot change anything sees: each row and its product. */
function ReadOnlyParts({
  rows,
  labels,
}: {
  rows: { name: string; parent: string | null; spend: string; product: string }[]
  labels: { none: string; title: string }
}) {
  return (
    <section aria-label={labels.title} className="rounded-xl border border-border bg-card p-5">
      <ul className="flex flex-col divide-y divide-border text-sm">
        {rows.map((r) => (
          <li
            key={`${r.parent ?? ''}${r.name}`}
            className={`flex flex-wrap justify-between gap-2 py-2 ${r.parent ? 'pl-6' : ''}`}
          >
            <span>{r.name}</span>
            <span className="tabular-nums">{r.spend}</span>
            <span className="text-muted-foreground">{r.product || labels.none}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
