import { listCostShares } from '@octadash/db'
import { AI_PRICES_DATE } from '@octadash/integrations'
import { PlusIcon, TriangleAlertIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { MetricChart } from '@/components/metric-chart'
import { PeriodLink } from '@/components/period-link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { type CostsState, costsHref, daysBetween } from '@/lib/costs'
import { customerHref } from '@/lib/customers'
import { digitsOf, formatMoney, pointsBetween } from '@/lib/money'
import { dayIn, percentChange } from '@/lib/period'
import { cn } from '@/lib/utils'
import { type AccountSummary, loadAccounts } from '@/server/accounts'
import { loadConnectionSetup } from '@/server/connection-setup'
import { services } from '@/server/context'
import { APP_CALLS, APP_USAGE, EXPENSES, loadCosts } from '@/server/costs'
import { canManage, requireOrg } from '@/server/session'
import { AreaProductsPage } from './area-start'
import { AccountProducts, CostsStartView } from './area-start-accounts'
import { AiDetailCard } from './costs-ai-detail'
import { formatDays, PeriodNav } from './period-nav'
import { UsagePricesCard } from './usage-prices'
/**
 * Costs, as closed in the Costs canvas: spend, the month's forecast against
 * the budget, AI today against its average and the margin on top; the daily
 * chart; margin by product; spend by provider with how often each is read.
 */
export async function CostsView({
  orgId,
  projectIds,
  path,
  state,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/costs", "/g/<slug>/costs", "/p/<slug>/costs". */
  path: string
  state: CostsState
  group?: string
  product?: { name: string; slug: string }
}) {
  const [data, t, locale, format] = await Promise.all([
    loadCosts(orgId, projectIds, state),
    getTranslations('costsArea'),
    getLocale(),
    getFormatter(),
  ])
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}%`
  const several = data.projects.length > 1
  const usd = (dollars: number) => formatMoney(dollars * 100, 'USD', locale)
  const setupOf = (slug: string) => `/p/${slug}/costs?dialog=add`
  const { org, access } = await requireOrg()
  const manager = canManage(org.role)
  // Spend of an account that no product takes counts for nobody: every product
  // looks cheaper than it is. All products shows it until someone gives it one.
  const waiting: AccountSummary[] =
    !product && !group && access === null
      ? (await loadAccounts(orgId)).filter((a) => a.group === 'costs' && a.unassigned.length > 0)
      : []
  // The product's part of each account, to say where each number comes from.
  const productId = product && projectIds?.length === 1 ? projectIds[0] : null
  const myShares = productId
    ? (await listCostShares(services().db, orgId)).filter((s) => s.projectId === productId)
    : []

  if (
    data.connected === 0 &&
    data.aiCalls.calls === 0 &&
    data.usage.events === 0 &&
    data.expenses === 0
  ) {
    const setup = await loadConnectionSetup(orgId, data.projects, 'costs')
    const [first] = setup
    if (product && first) return <CostsStartView orgId={orgId} product={product} setup={first} />
    return (
      <AreaProductsPage
        title={t('title')}
        intro={
          group
            ? t('introGroup', { group, currency: data.currency })
            : t('intro', { currency: data.currency })
        }
      >
        <AccountProducts area="costs" setup={setup} folded={false} />
      </AreaProductsPage>
    )
  }

  const change = (now: number, before: number) => {
    const c = percentChange(now, before)
    return c === null || c === 0 ? null : { c, text: `${c > 0 ? '↑' : '↓'} ${Math.abs(c)}%` }
  }
  const marginDelta = (() => {
    const p = pointsBetween(
      data.totals.margin === null ? null : Math.round(data.totals.margin),
      data.previous.margin === null ? null : Math.round(data.previous.margin),
    )
    return p === null || p === 0
      ? null
      : { c: p, text: `${p > 0 ? '↑' : '↓'} ${Math.abs(p)} ${t('pts')}`, points: true }
  })()
  const aiChange = data.ai.average > 0 ? change(data.ai.today, data.ai.average) : null
  const budget = data.month.budget
  const over = budget !== null && budget.forecast > budget.amount
  const nearing = budget !== null && !over && budget.forecast >= (budget.amount * budget.warn) / 100
  const tiles: {
    id: 'spend' | 'forecast' | 'ai' | 'margin'
    value: string
    delta: { c: number; text: string; points?: boolean } | null
    /** True when up is bad: spend. */
    upIsBad: boolean
    note?: string
    warn?: boolean
  }[] = [
    {
      id: 'spend',
      value: money(data.totals.spend),
      delta: change(data.totals.spend, data.previous.spend),
      upIsBad: true,
    },
    {
      id: 'forecast',
      value: money(data.month.forecast),
      delta: null,
      upIsBad: true,
      note:
        budget === null
          ? t('tiles.noBudget')
          : !budget.all
            ? t('tiles.budgetSome', {
                count: budget.products,
                forecast: money(budget.forecast),
                budget: money(budget.amount),
              })
            : over
              ? t('tiles.overBudget', { budget: money(budget.amount) })
              : t('tiles.budget', { budget: money(budget.amount) }),
      warn: over || nearing,
    },
    {
      id: 'ai',
      value: money(data.ai.today),
      delta: aiChange,
      upIsBad: true,
      note:
        data.ai.top && several
          ? t('tiles.aiTop', {
              product: data.ai.top.name,
              times: format.number(data.ai.top.times, { maximumFractionDigits: 1 }),
            })
          : undefined,
    },
    { id: 'margin', value: pct(data.totals.margin), delta: marginDelta, upIsBad: false },
  ]

  const digits = digitsOf(data.currency)
  const major = (minor: number) => minor / 10 ** digits
  const offset = data.previousSeries.length - data.series.length
  const chartPoints = data.series.map((p, i) => {
    const before = data.previousSeries[i + offset]
    return {
      at: `${p.day}T12:00:00Z`,
      current: major(p.spend),
      previous: before ? major(before.spend) : null,
    }
  })

  const intro = product
    ? t('introOne', { product: product.name, currency: data.currency })
    : group
      ? t('introGroup', { group, currency: data.currency })
      : t('intro', { currency: data.currency })

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{intro}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={`${path}/expenses`}>{t('expensesLink')}</Link>
          </Button>
          {product && manager && (
            <>
              <Button asChild variant="outline" size="sm">
                <Link href={`/p/${product.slug}/costs?dialog=budget`} scroll={false}>
                  {t('budget')}
                </Link>
              </Button>
              <Button asChild size="sm">
                <Link href={setupOf(product.slug)} scroll={false}>
                  <PlusIcon data-icon="inline-start" aria-hidden />
                  {t('add')}
                </Link>
              </Button>
            </>
          )}
          <PeriodNav
            choice={state.period}
            href={(period) => costsHref(path, { period })}
            timeZone={data.timeZone}
            periods="costs"
          />
        </div>
      </div>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}
      {data.unconverted.length > 0 && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('unconverted', { currencies: data.unconverted.join(', ') })}
        </p>
      )}

      {waiting.length > 0 && (
        <section
          aria-labelledby="costs-waiting"
          className="flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm"
        >
          <h2 id="costs-waiting" className="flex items-center gap-1.5 font-medium">
            <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warn" />
            {t('waiting.title')}
          </h2>
          <p className="text-muted-foreground">{t('waiting.body')}</p>
          <ul className="flex flex-col gap-1">
            {waiting.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline gap-x-2">
                <Link
                  href={`/settings/integrations/${a.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {a.kind ? t('waiting.account', { kind: a.kind, name: a.name }) : a.name}
                </Link>
                <span className="tabular-nums">
                  {a.unassigned.map((m) => formatMoney(m.amount, m.currency, locale)).join(' + ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section
        aria-label={t('tiles.label')}
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
      >
        {tiles.map((tile) => {
          const good = tile.delta ? (tile.upIsBad ? tile.delta.c < 0 : tile.delta.c > 0) : false
          return (
            <div
              key={tile.id}
              className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4"
            >
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                {tile.id === 'spend'
                  ? state.period.id === 'custom'
                    ? t('tiles.spendOf.custom', {
                        range: formatDays(
                          data.period.from,
                          data.period.to,
                          locale,
                          dayIn(new Date(), data.timeZone),
                        ),
                      })
                    : t(`tiles.spendOf.${state.period.id === '24h' ? 'today' : state.period.id}`)
                  : t(`tiles.${tile.id}`)}
                {(tile.id === 'forecast' || tile.id === 'margin') && (
                  <InfoTip
                    label={t(`tiles.${tile.id}InfoLabel`)}
                    title={t(`tiles.${tile.id}Title`)}
                  >
                    {t(`tiles.${tile.id}Info`)}
                  </InfoTip>
                )}
              </span>
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-display text-2xl font-semibold tabular-nums">
                  {tile.value}
                </span>
                {tile.delta && (
                  <span className={cn('text-sm tabular-nums', good ? 'text-ok' : 'text-error')}>
                    {tile.delta.text}
                    <span className="sr-only">
                      {' '}
                      {tile.delta.points
                        ? t('changePoints', { change: tile.delta.c })
                        : tile.id === 'ai'
                          ? t('changeAverage', { change: tile.delta.c })
                          : t('change', { change: tile.delta.c })}
                    </span>
                  </span>
                )}
              </span>
              {tile.note && (
                <span
                  className={cn(
                    'flex items-center gap-1 text-xs',
                    tile.warn ? 'font-medium text-error' : 'text-muted-foreground',
                  )}
                >
                  {tile.warn && <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />}
                  {tile.note}
                </span>
              )}
            </div>
          )
        })}
      </section>

      <MetricChart
        metrics={[
          {
            id: 'spend',
            label: t('chart.spend'),
            unit: 'count',
            currency: data.currency,
            points: chartPoints,
          },
        ]}
        marks={[]}
        labels={{
          current: t('chart.current'),
          previous: t('chart.previous'),
          emergency: t('chart.emergency'),
          asTable: t('chart.asTable'),
          time: t('chart.time'),
        }}
        locale={locale}
        timeZone={data.timeZone}
        bucket="day"
        span={daysBetween(data.period.from, data.period.to).length <= 7 ? '7d' : '30d'}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle>
              <h2 className="text-base font-semibold">{t('table.title')}</h2>
            </CardTitle>
            <p className="text-xs text-muted-foreground">{t('table.revenue')}</p>
          </CardHeader>
          <CardContent>
            <Table scrollLabel={t('table.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('table.product')}</TableHead>
                  <TableHead className="text-right">{t('table.cost')}</TableHead>
                  <TableHead className="text-right">{t('table.revenueColumn')}</TableHead>
                  <TableHead className="text-right">{t('table.margin')}</TableHead>
                  <TableHead>{t('table.note')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byProduct.map((row) => (
                  <TableRow key={row.project.id}>
                    <TableCell className="font-medium">
                      <PeriodLink href={`/p/${row.project.slug}/costs`} className="hover:underline">
                        {row.project.name}
                      </PeriodLink>
                    </TableCell>
                    {row.connected ? (
                      <>
                        <TableCell className="text-right tabular-nums">{money(row.cost)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.revenue > 0 ? money(row.revenue) : '–'}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'text-right tabular-nums',
                            row.margin !== null && row.margin < 0 && 'font-semibold text-error',
                          )}
                        >
                          {pct(row.margin)}
                        </TableCell>
                        <TableCell className="text-sm">
                          {row.aiTimes !== null && (
                            <span className="inline-flex items-center gap-1 font-medium text-error">
                              <TriangleAlertIcon aria-hidden className="size-3.5" />
                              {t('table.aiTimes', {
                                times: format.number(row.aiTimes, { maximumFractionDigits: 1 }),
                              })}
                            </span>
                          )}
                          {row.aiTimes === null && row.budget && (
                            <span className="inline-flex items-center gap-1 font-medium text-error">
                              <TriangleAlertIcon aria-hidden className="size-3.5" />
                              {t(`table.budget.${row.budget}`)}
                            </span>
                          )}
                          {row.aiTimes === null &&
                            !row.budget &&
                            row.margin !== null &&
                            row.margin < 0 && (
                              <span className="font-medium text-error">{t('table.loss')}</span>
                            )}
                        </TableCell>
                      </>
                    ) : (
                      <TableCell colSpan={4} className="text-right text-sm">
                        <Link
                          href={setupOf(row.project.slug)}
                          className="text-brand underline underline-offset-2"
                        >
                          {t('table.connect')}
                        </Link>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {product ? t('sources.title', { product: product.name }) : t('providers.title')}
                <InfoTip label={t('sources.infoLabel')} title={t('sources.infoTitle')}>
                  {t('sources.info')}
                </InfoTip>
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {data.byProvider.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('providers.empty')}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.byProvider.map((p) => {
                  const account =
                    p.provider !== APP_CALLS && p.provider !== APP_USAGE && p.provider !== EXPENSES
                  const share = myShares.find((s) => s.connectionId === p.id)
                  const part = !share
                    ? null
                    : [
                        share.tags.length > 0
                          ? t('sources.tags', { count: share.tags.length })
                          : '',
                        share.rest
                          ? p.split === 'percent'
                            ? share.percent === null
                              ? t('sources.restEven')
                              : t('sources.restPercent', {
                                  percent: format.number(share.percent, {
                                    maximumFractionDigits: 2,
                                  }),
                                })
                            : t(`sources.rest.${p.split}`)
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                  const why =
                    p.amount !== 0 || !account || p.status !== 'ok'
                      ? null
                      : share && share.tags.length === 0 && !share.rest
                        ? t('sources.zero.noPart')
                        : p.provider === 'fixed'
                          ? t('sources.zero.bill')
                          : p.syncedAt
                            ? t('sources.zero.read', {
                                time: format.relativeTime(p.syncedAt, new Date()),
                              })
                            : t('sources.zero.waiting')
                  return (
                    <li key={p.id} className="flex items-start justify-between gap-3 py-2.5">
                      <span className="flex min-w-0 flex-col gap-0.5">
                        {account ? (
                          <Link
                            href={`/settings/integrations/${p.id}`}
                            className="truncate font-medium hover:underline"
                          >
                            {p.label}
                          </Link>
                        ) : p.provider === EXPENSES ? (
                          <Link
                            href={`${path}/expenses`}
                            className="truncate font-medium hover:underline"
                          >
                            {t('providers.expenses')}
                          </Link>
                        ) : (
                          <span className="truncate font-medium">
                            {p.provider === APP_CALLS ? t('providers.calls') : p.name}
                          </span>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {p.provider === APP_CALLS
                            ? t('providers.callsHow')
                            : p.provider === EXPENSES
                              ? t('providers.expensesHow')
                              : p.provider === APP_USAGE
                                ? t('providers.usageHow')
                                : `${t(`providers.how.${p.provider === 'fixed' ? 'fixed' : 'api'}`)} · ${t(`providers.every.${p.every}`)}`}
                        </span>
                        {part && (
                          <span className="text-xs">
                            {t('sources.part', { product: product?.name ?? '', part })}
                          </span>
                        )}
                        {p.status === 'failing' && (
                          <span className="flex items-center gap-1 text-xs font-medium text-error">
                            <TriangleAlertIcon aria-hidden className="size-3.5" />
                            {t('providers.failing')}
                          </span>
                        )}
                        {p.status === 'importing' && (
                          <span className="text-xs text-muted-foreground">
                            {t('providers.importing')}
                          </span>
                        )}
                        {why && <span className="text-xs text-muted-foreground">{why}</span>}
                        {product && manager && account && (
                          <Link
                            href={`/p/${product.slug}/costs?dialog=part:${p.id}`}
                            scroll={false}
                            className="self-start text-xs text-brand underline underline-offset-4"
                          >
                            {t('sources.change')}
                          </Link>
                        )}
                        {product && p.provider === APP_USAGE && (
                          <Link
                            href="#prices"
                            className="self-start text-xs text-brand underline underline-offset-4"
                          >
                            {t('sources.prices')}
                          </Link>
                        )}
                      </span>
                      <span className="font-display font-semibold tabular-nums">
                        {money(p.amount)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
            {data.general !== 0 && (
              <p className="text-xs text-muted-foreground">
                {t('providers.general', { amount: money(data.general) })}{' '}
                <Link href="/all/result" className="text-brand underline underline-offset-4">
                  {t('providers.generalLink')}
                </Link>
              </p>
            )}
            {product && manager && (
              <Button asChild variant="outline" size="sm" className="self-start">
                <Link href={setupOf(product.slug)} scroll={false}>
                  <PlusIcon data-icon="inline-start" aria-hidden />
                  {t('add')}
                </Link>
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      {data.aiCalls.calls > 0 && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {t('aiCalls.title')}
                <InfoTip label={t('aiCalls.infoLabel')} title={t('aiCalls.title')}>
                  {t('aiCalls.info', {
                    date: format.dateTime(new Date(AI_PRICES_DATE), { dateStyle: 'medium' }),
                  })}
                </InfoTip>
              </h2>
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              {t('aiCalls.total', {
                calls: data.aiCalls.calls,
                cost: usd(data.aiCalls.cost),
              })}
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {data.aiCalls.twoPaths
              .filter((row) => row.withoutId > 0)
              .map((row) => (
                <p
                  key={row.product.slug}
                  className="flex items-start gap-1.5 text-sm font-medium text-error"
                >
                  <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {t('aiCalls.twoPaths', {
                      product: row.product.name,
                      broadcast: row.broadcast,
                      app: row.app,
                      count: row.withoutId,
                    })}{' '}
                    <a
                      href={`https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/send-data/ai#one-call-two-paths`}
                      className="underline"
                    >
                      {t('aiCalls.twoPathsHelp')}
                    </a>
                  </span>
                </p>
              ))}
            <Table scrollLabel={t('aiCalls.title')}>
              <TableHeader>
                <TableRow>
                  {several && <TableHead>{t('aiCalls.product')}</TableHead>}
                  <TableHead>{t('aiCalls.model')}</TableHead>
                  <TableHead className="text-right">{t('aiCalls.calls')}</TableHead>
                  <TableHead className="text-right">{t('aiCalls.input')}</TableHead>
                  <TableHead className="text-right">{t('aiCalls.output')}</TableHead>
                  <TableHead className="text-right">{t('aiCalls.cost')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.aiCalls.rows.map((row) => (
                  <TableRow key={`${row.projectId}:${row.provider}:${row.model}`}>
                    {several && (
                      <TableCell>
                        <PeriodLink
                          href={`/p/${row.product.slug}/costs`}
                          className="font-medium hover:underline"
                        >
                          {row.product.name}
                        </PeriodLink>
                      </TableCell>
                    )}
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-medium">{row.model}</span>
                        {row.provider && (
                          <span className="text-xs text-muted-foreground">{row.provider}</span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(row.calls)}
                      {row.errors > 0 && (
                        <span className="block text-xs text-error">
                          {t('aiCalls.errors', { count: row.errors })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(row.inputTokens, { notation: 'compact' })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(row.outputTokens, { notation: 'compact' })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.unpriced === row.calls ? (
                        <span className="text-xs text-muted-foreground">
                          {t('aiCalls.noPrice')}
                        </span>
                      ) : (
                        usd(row.cost)
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {data.aiCalls.unpriced > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('aiCalls.unpriced', { count: data.aiCalls.unpriced })}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {data.aiCalls.calls > 0 && <AiDetailCard detail={data.aiCalls.detail} several={several} />}

      {data.usage.events > 0 && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {t('usage.title')}
                <InfoTip label={t('usage.infoLabel')} title={t('usage.title')}>
                  {t('usage.info')}
                </InfoTip>
              </h2>
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              {t('usage.total', { count: data.usage.events })}
            </p>
          </CardHeader>
          <CardContent>
            <Table scrollLabel={t('usage.title')}>
              <TableHeader>
                <TableRow>
                  {several && <TableHead>{t('usage.product')}</TableHead>}
                  <TableHead>{t('usage.item')}</TableHead>
                  <TableHead className="text-right">{t('usage.quantity')}</TableHead>
                  <TableHead className="text-right">{t('usage.list')}</TableHead>
                  <TableHead className="text-right">{t('usage.cost')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.usage.rows.map((row) => (
                  <TableRow key={`${row.projectId}:${row.provider}:${row.item}`}>
                    {several && (
                      <TableCell>
                        <PeriodLink
                          href={`/p/${row.product.slug}/costs`}
                          className="font-medium hover:underline"
                        >
                          {row.product.name}
                        </PeriodLink>
                      </TableCell>
                    )}
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-medium">{row.provider}</span>
                        <span className="text-xs text-muted-foreground">
                          {row.item || t('usage.noItem')}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {format.number(row.quantity, { maximumFractionDigits: 6 })}
                      {row.unit && (
                        <span className="block text-xs text-muted-foreground">{row.unit}</span>
                      )}
                      {row.freeUnits > 0 && (
                        <span className="block text-xs text-muted-foreground">
                          {t('usage.free', {
                            count: format.number(row.freeUnits, { maximumFractionDigits: 2 }),
                          })}
                        </span>
                      )}
                      {row.noPrice > 0 && (
                        <span className="block text-xs text-warn">
                          {t('usage.noPrice', {
                            count: format.number(row.noPrice, { maximumFractionDigits: 6 }),
                          })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">
                      {money(row.list)}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {money(row.cost)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {data.usage.list !== data.usage.cost && (
              <p className="mt-3 text-xs text-muted-foreground">
                {t('usage.saved', {
                  list: money(data.usage.list),
                  cost: money(data.usage.cost),
                })}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {data.usage.freeTiers.length > 0 && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {t('freeTiers.title')}
                <InfoTip label={t('freeTiers.infoLabel')} title={t('freeTiers.title')}>
                  {t('freeTiers.info')}
                </InfoTip>
              </h2>
            </CardTitle>
            {product && (
              <Link href="#prices" className="text-xs text-brand underline underline-offset-4">
                {t('freeTiers.manage')}
              </Link>
            )}
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y divide-border">
              {data.usage.freeTiers.map((tier) => {
                const renews = new Date(`${tier.period.to}T12:00:00Z`)
                renews.setUTCDate(renews.getUTCDate() + 1)
                const name = [tier.provider, tier.item, tier.account].filter(Boolean).join(' · ')
                return (
                  <li key={tier.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium">{name}</span>
                      {tier.state && (
                        <Badge variant={tier.state === 'over' ? 'error' : 'warn'}>
                          {t(`freeTiers.${tier.state}`)}
                        </Badge>
                      )}
                    </div>
                    {tier.percent !== null && (
                      <Progress
                        value={Math.min(100, tier.percent)}
                        aria-label={t('freeTiers.progress', { name, percent: pct(tier.percent) })}
                        className={cn(
                          'h-2',
                          tier.state === 'over'
                            ? '[&>[data-slot=progress-indicator]]:bg-error'
                            : tier.state === 'near'
                              ? '[&>[data-slot=progress-indicator]]:bg-warn'
                              : '',
                        )}
                      />
                    )}
                    <p className="text-xs text-muted-foreground">
                      {[
                        tier.terms.freeQuantity
                          ? t('freeTiers.units', {
                              used: format.number(tier.used, { maximumFractionDigits: 2 }),
                              free: format.number(tier.terms.freeQuantity, {
                                maximumFractionDigits: 2,
                              }),
                            })
                          : null,
                        tier.credit > 0
                          ? t('freeTiers.credit', {
                              used: money(tier.creditUsed),
                              credit: money(tier.credit),
                            })
                          : null,
                        tier.cost > 0 ? t('freeTiers.charged', { amount: money(tier.cost) }) : null,
                        t('freeTiers.renews', {
                          date: format.dateTime(renews, {
                            day: 'numeric',
                            month: 'short',
                            timeZone: 'UTC',
                          }),
                        }),
                        tier.products.length > 1
                          ? t('freeTiers.shared', {
                              products: format.list(
                                tier.products.map((p) => p.name),
                                { type: 'conjunction' },
                              ),
                            })
                          : tier.products.length === 0
                            ? t('freeTiers.everyProduct')
                            : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </li>
                )
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {data.customers.length > 0 && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {t('customers.title')}
                <InfoTip label={t('customers.infoLabel')} title={t('customers.title')}>
                  {t('customers.info')}
                </InfoTip>
              </h2>
            </CardTitle>
            {data.customerCount > data.customers.length && (
              <p className="text-xs text-muted-foreground">
                {t('customers.more', {
                  shown: data.customers.length,
                  count: data.customerCount,
                })}
              </p>
            )}
          </CardHeader>
          <CardContent>
            <Table scrollLabel={t('customers.title')}>
              <TableHeader>
                <TableRow>
                  {several && <TableHead>{t('customers.product')}</TableHead>}
                  <TableHead>{t('customers.customer')}</TableHead>
                  <TableHead className="text-right">{t('customers.revenue')}</TableHead>
                  <TableHead className="text-right">{t('customers.cost')}</TableHead>
                  <TableHead className="text-right">{t('customers.profit')}</TableHead>
                  <TableHead className="text-right">{t('customers.margin')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.customers.map((row) => (
                  <TableRow key={`${row.product.id}:${row.id}`}>
                    {several && (
                      <TableCell>
                        <PeriodLink
                          href={`/p/${row.product.slug}/costs`}
                          className="font-medium hover:underline"
                        >
                          {row.product.name}
                        </PeriodLink>
                      </TableCell>
                    )}
                    <TableCell>
                      <span className="flex flex-col">
                        <Link
                          href={customerHref(row.product.slug, row.id)}
                          className="font-medium hover:underline"
                        >
                          {row.name ?? row.id}
                        </Link>
                        {row.name && (
                          <span className="text-xs text-muted-foreground">{row.id}</span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.revenue !== 0 ? (
                        money(row.revenue)
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {t('customers.noRevenue')}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(row.cost)}</TableCell>
                    <TableCell
                      className={cn(
                        'text-right tabular-nums',
                        row.profit < 0 && 'font-semibold text-error',
                      )}
                    >
                      {money(row.profit)}
                      {row.profit < 0 && (
                        <span className="block text-xs font-medium">{t('customers.loss')}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{pct(row.margin)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {product && productId && (data.usage.events > 0 || data.usage.freeTiers.length > 0) && (
        <Card className="min-w-0">
          <CardContent>
            <UsagePricesCard
              orgId={orgId}
              project={{ id: productId, slug: product.slug, name: product.name }}
              manager={manager}
            />
          </CardContent>
        </Card>
      )}
    </div>
  )
}
