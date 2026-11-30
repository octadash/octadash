import {
  getOrganizationSettings,
  listConnections,
  listCostBudgets,
  listCostShares,
} from '@octadash/db'
import { costProvider } from '@octadash/integrations'
import {
  BotIcon,
  ChevronRightIcon,
  PencilLineIcon,
  PlugIcon,
  ReceiptIcon,
  SettingsIcon,
} from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { CostConnectForm } from '@/components/cost-connect-form'
import { CostBudgetForm, CostShareForm, StopCostDialog } from '@/components/cost-connection-forms'
import { Card, CardContent } from '@/components/ui/card'
import { UrlDialog } from '@/components/url-dialog'
import { digitsOf, formatMoney } from '@/lib/money'
import { type Amounts, accountLabel, loadAccountParts } from '@/server/accounts'
import { costConnectProps, costTagLabel } from '@/server/connection-setup'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { AppCosts } from './app-costs'
import { OpenRouterBroadcast } from './openrouter-broadcast'

/** The dialogs of a product's Costs page, opened by `?dialog=`. */
export type CostDialog = 'add' | 'connect' | 'app' | 'budget' | `part:${string}`

export function parseCostDialog(value: unknown): CostDialog | null {
  if (typeof value !== 'string') return null
  if (value === 'add' || value === 'connect' || value === 'app' || value === 'budget') return value
  return /^part:[0-9a-f-]{36}$/.test(value) ? (value as CostDialog) : null
}

const hrefOf = (slug: string, dialog: CostDialog) => `/p/${slug}/costs?dialog=${dialog}`

/** One choice of "Add a cost": an icon, a title, a line, a link. */
function Choice({
  href,
  icon,
  title,
  body,
}: {
  href: string
  icon: ReactNode
  title: string
  body: string
}) {
  return (
    <li>
      <Link
        href={href}
        scroll={false}
        className="flex items-start gap-3 rounded-lg border border-border p-3 hover:bg-secondary/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <span aria-hidden className="mt-0.5 text-muted-foreground">
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">{title}</span>
          <span className="text-sm text-muted-foreground">{body}</span>
        </span>
        <ChevronRightIcon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      </Link>
    </li>
  )
}

/**
 * "Add a cost", "Connect an account", "Costs the app reports", "Budget" and
 * one account's part for this product. Only managers get them.
 */
export async function ProductCostDialogs({
  project,
  dialog,
}: {
  project: { id: string; name: string; slug: string }
  dialog: CostDialog | null
}) {
  if (!dialog) return null
  const { org } = await requireOrg()
  if (!canManage(org.role)) return null
  const { db } = services()
  const [t, locale, format] = await Promise.all([
    getTranslations('productCosts'),
    getLocale(),
    getFormatter(),
  ])

  if (dialog === 'add') {
    const [connections, shares] = await Promise.all([
      listConnections(db, org.id),
      listCostShares(db, org.id),
    ])
    const free = connections.filter(
      (c) =>
        (c.integration === 'fixed' || costProvider(c.integration)) &&
        !shares.some((s) => s.connectionId === c.id && s.projectId === project.id),
    )
    return (
      <UrlDialog title={t('add.title')} description={t('add.body', { product: project.name })}>
        <div className="flex flex-col gap-5">
          {free.length > 0 && (
            <section aria-labelledby="add-existing" className="flex flex-col gap-2">
              <h3 id="add-existing" className="text-sm font-medium">
                {t('add.existing')}
              </h3>
              <ul className="flex flex-col gap-2">
                {free.map((c) => {
                  const others = shares.filter((s) => s.connectionId === c.id).length
                  return (
                    <Choice
                      key={c.id}
                      href={hrefOf(project.slug, `part:${c.id}`)}
                      icon={
                        c.integration === 'fixed' ? (
                          <ReceiptIcon className="size-4" />
                        ) : (
                          <PlugIcon className="size-4" />
                        )
                      }
                      title={c.integration === 'fixed' ? c.name : accountLabel(c)}
                      body={
                        others > 0
                          ? t('add.existingShared', { count: others })
                          : t('add.existingFree')
                      }
                    />
                  )
                })}
              </ul>
            </section>
          )}
          <section aria-labelledby="add-new" className="flex flex-col gap-2">
            <h3 id="add-new" className="text-sm font-medium">
              {t('add.new')}
            </h3>
            <ul className="flex flex-col gap-2">
              <Choice
                href={hrefOf(project.slug, 'connect')}
                icon={<PlugIcon className="size-4" />}
                title={t('add.connect')}
                body={t('add.connectBody')}
              />
              <Choice
                href={hrefOf(project.slug, 'app')}
                icon={<BotIcon className="size-4" />}
                title={t('add.app')}
                body={t('add.appBody')}
              />
              <Choice
                href={`/p/${project.slug}/costs/expenses?dialog=expense`}
                icon={<PencilLineIcon className="size-4" />}
                title={t('add.expense')}
                body={t('add.expenseBody')}
              />
            </ul>
          </section>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <SettingsIcon aria-hidden className="size-4" />
            <Link href="/settings/integrations" className="text-brand underline underline-offset-4">
              {t('add.all')}
            </Link>
          </p>
        </div>
      </UrlDialog>
    )
  }

  if (dialog === 'connect')
    return (
      <UrlDialog
        wide
        title={t('connect.title')}
        description={t('connect.body', { product: project.name })}
      >
        <CostConnectForm {...(await costConnectProps(org.id, project.slug, project.name))} />
      </UrlDialog>
    )

  if (dialog === 'app')
    return (
      <UrlDialog wide title={t('app.title')} description={t('app.body')}>
        <div className="flex flex-col gap-6">
          <Card>
            <CardContent>
              <AppCosts orgId={org.id} slug={project.slug} />
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <OpenRouterBroadcast orgId={org.id} slug={project.slug} heading="h2" />
            </CardContent>
          </Card>
        </div>
      </UrlDialog>
    )

  if (dialog === 'budget') {
    const [budgets, settings] = await Promise.all([
      listCostBudgets(db, org.id),
      getOrganizationSettings(db, org.id),
    ])
    const budget = budgets.find((b) => b.projectId === project.id)
    return (
      <UrlDialog title={t('budget.title', { product: project.name })}>
        <CostBudgetForm
          slug={project.slug}
          currency={settings.currency}
          amount={budget ? String(budget.amount / 10 ** digitsOf(settings.currency)) : ''}
          warn={budget?.warn ?? 80}
        />
      </UrlDialog>
    )
  }

  // One account's part for this product: its rows, the ones another product
  // already takes shown with that product's name.
  const account = await loadAccountParts(org.id, dialog.slice('part:'.length))
  if (!account || account.group === 'money') return null
  const nameOf = new Map(account.products.map((p) => [p.id, p.name]))
  const money = (list: Amounts) =>
    list.map((a) => formatMoney(a.amount, a.currency, locale)).join(' + ')
  const mine = (await listCostShares(db, org.id)).find(
    (s) => s.connectionId === account.connection.id && s.projectId === project.id,
  )
  const others = new Set(
    [
      ...account.rows.flatMap((r) => (r.owner ? [r.owner] : [])),
      ...account.restProducts.map((r) => r.projectId),
    ].filter((id) => id !== project.id),
  ).size
  return (
    <UrlDialog
      wide
      title={t('part.title', { product: project.name, account: account.label })}
      description={
        account.provider
          ? t('part.body', { product: project.name })
          : t('part.bodyBill', { product: project.name })
      }
    >
      <div className="flex flex-col gap-4">
        <CostShareForm
          slug={project.slug}
          connectionId={account.connection.id}
          product={project.name}
          tagName={account.provider ? costTagLabel(account.provider, locale) : null}
          split={account.split}
          others={others}
          initial={mine ?? undefined}
          tags={
            account.provider
              ? account.rows.map((r) => ({
                  id: r.id,
                  name: r.name,
                  parent: r.parent ?? undefined,
                  spend: r.spend.length > 0 ? money(r.spend) : undefined,
                  taken: r.owner && r.owner !== project.id ? nameOf.get(r.owner) : undefined,
                  suggested: r.suggestion === project.id,
                }))
              : null
          }
        />
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <Link
            href={`/settings/integrations/${account.connection.id}`}
            className="text-sm text-brand underline underline-offset-4"
          >
            {t('part.account', { account: account.label })}
          </Link>
          {mine && (
            <StopCostDialog
              slug={project.slug}
              connectionId={account.connection.id}
              name={account.label}
            />
          )}
        </div>
        {account.provider && account.month && (
          <p className="text-xs text-muted-foreground">
            {t('part.spendNote', {
              month: format.dateTimeRange(
                new Date(`${account.month.from}T12:00:00Z`),
                new Date(`${account.month.to}T12:00:00Z`),
                { day: 'numeric', month: 'short', timeZone: 'UTC' },
              ),
            })}
          </p>
        )}
      </div>
    </UrlDialog>
  )
}
