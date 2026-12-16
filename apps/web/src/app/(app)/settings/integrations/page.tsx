import { CircleCheckIcon, LoaderCircleIcon, PlugIcon, TriangleAlertIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { ConnectAccountDialog } from '@/components/connect-account-dialog'
import { InfoTip } from '@/components/info-tip'
import { SettingsHeader } from '@/components/settings-page'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatMoney } from '@/lib/money'
import { type AccountGroup, type AccountSummary, loadAccounts } from '@/server/accounts'
import { canManage, requireWholeOrg } from '@/server/session'
import { DeployConnections } from '@/views/deploy-connections'
import { EmailConnections } from '@/views/email-connections'
import { InfraConnections } from '@/views/infra-connections'
import { SearchConnections } from '@/views/search-connections'
import { StoreConnections } from '@/views/store-connections'
import { TrackerConnections } from '@/views/tracker-connections'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.integrationsPage')
  return { title: t('title') }
}

const GROUPS: AccountGroup[] = ['costs', 'fixed', 'money']

/**
 * Settings › Integrations: every account the organization connected, in
 * three groups (AI and infrastructure read with a key, fixed bills, payment
 * gateways). Each opens its own page, where every project or key is given
 * to a product. What no product takes this month shows here, so it is never
 * lost in silence.
 */
export default async function IntegrationsPage() {
  const { org } = await requireWholeOrg()
  const [t, format, locale, accounts] = await Promise.all([
    getTranslations('settings.integrationsPage'),
    getFormatter(),
    getLocale(),
    loadAccounts(org.id),
  ])
  const now = new Date()
  const manager = canManage(org.role)
  const money = (list: AccountSummary['unassigned']) =>
    list.map((a) => formatMoney(a.amount, a.currency, locale)).join(' + ')
  const dialog = manager ? (
    <ConnectAccountDialog
      labels={{
        button: t('connect.button'),
        title: t('connect.title'),
        body: t('connect.body'),
        area: t('connect.area'),
        areas: { costs: t('areas.costs'), money: t('areas.money') },
        areaHints: { costs: t('connect.costsHint'), money: t('connect.moneyHint') },
        go: t('connect.go'),
      }}
    />
  ) : null

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <SettingsHeader
        title={t('title')}
        intro={
          <span className="inline-flex flex-wrap items-center gap-1">
            {t('intro')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </span>
        }
        action={dialog}
      />
      {accounts.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          {dialog}
        </Empty>
      ) : (
        GROUPS.map((group) => {
          const rows = accounts.filter((a) => a.group === group)
          if (rows.length === 0) return null
          return (
            <section key={group} aria-labelledby={`group-${group}`} className="flex flex-col gap-3">
              <div className="flex flex-col gap-0.5">
                <h2 id={`group-${group}`} className="font-semibold">
                  {t(`groups.${group}.title`)}
                </h2>
                <p className="text-sm text-muted-foreground">{t(`groups.${group}.body`)}</p>
              </div>
              <div className="rounded-xl border border-border bg-card">
                <Table scrollLabel={t(`groups.${group}.title`)}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('columns.account')}</TableHead>
                      <TableHead>{t('columns.state')}</TableHead>
                      <TableHead>{t('columns.products')}</TableHead>
                      {group === 'costs' && (
                        <TableHead className="text-right">
                          <span className="inline-flex items-center gap-1">
                            {t('columns.unassigned')}
                            <InfoTip label={t('unassignedLabel')} title={t('columns.unassigned')}>
                              {t('unassignedInfo')}
                            </InfoTip>
                          </span>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="align-top">
                          <div className="flex flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-2">
                              <Link
                                href={`/settings/integrations/${r.id}`}
                                className="font-medium text-brand underline-offset-4 hover:underline"
                              >
                                {r.name}
                              </Link>
                              {r.kind && r.name !== r.kind && (
                                <Badge variant="secondary">{r.kind}</Badge>
                              )}
                            </span>
                            {r.group !== 'fixed' && r.keyHint && (
                              <span className="font-mono text-xs text-muted-foreground">
                                {t('key', { hint: r.keyHint })}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="align-top text-sm whitespace-normal">
                          {r.group === 'fixed' ? (
                            <span className="text-muted-foreground">{t('state.bill')}</span>
                          ) : r.group === 'money' && r.products.length === 0 ? (
                            <span className="text-muted-foreground">{t('state.noProduct')}</span>
                          ) : r.status === 'failing' ? (
                            <span className="inline-flex items-start gap-1.5">
                              <TriangleAlertIcon
                                aria-hidden
                                className="mt-0.5 size-4 shrink-0 text-error"
                              />
                              <span>
                                <span className="font-medium text-error">{t('state.failing')}</span>
                                {r.error && (
                                  <span className="block max-w-64 wrap-anywhere text-xs text-muted-foreground">
                                    {r.error}
                                  </span>
                                )}
                              </span>
                            </span>
                          ) : r.status === 'importing' ? (
                            <span className="inline-flex items-center gap-1.5">
                              <LoaderCircleIcon
                                aria-hidden
                                className="size-4 text-muted-foreground"
                              />
                              {t('state.importing')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <CircleCheckIcon aria-hidden className="size-4 text-ok" />
                              {r.syncedAt
                                ? t('state.ok', { time: format.relativeTime(r.syncedAt, now) })
                                : t('state.waiting')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="min-w-40 align-top text-sm whitespace-normal">
                          {r.products.length === 0 ? (
                            <span className="text-muted-foreground">{t('noProducts')}</span>
                          ) : (
                            format.list(
                              r.products.map((p) => p.name),
                              { type: 'conjunction' },
                            )
                          )}
                        </TableCell>
                        {group === 'costs' && (
                          <TableCell className="text-right align-top text-sm whitespace-nowrap tabular-nums">
                            {r.unassigned.length > 0 ? (
                              <Link
                                href={`/settings/integrations/${r.id}`}
                                className="text-warn underline-offset-4 hover:underline"
                              >
                                {money(r.unassigned)}
                              </Link>
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          )
        })
      )}
      {accounts.length > 0 && <p className="text-sm text-muted-foreground">{t('howParts')}</p>}
      <InfraConnections orgId={org.id} manager={manager} />
      <DeployConnections orgId={org.id} manager={manager} />
      <EmailConnections orgId={org.id} manager={manager} />
      <TrackerConnections orgId={org.id} manager={manager} />
      <StoreConnections orgId={org.id} manager={manager} />
      <SearchConnections orgId={org.id} manager={manager} />
    </div>
  )
}
