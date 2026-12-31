import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { Suspense } from 'react'
import { InfoTip } from '@/components/info-tip'
import { LatestPayments } from '@/components/latest-payments'
import { MetricChart } from '@/components/metric-chart'
import { PeriodLink } from '@/components/period-link'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  digitsOf,
  formatMoney,
  type MoneyMetric,
  type MoneyState,
  moneyHref,
  pointsBetween,
} from '@/lib/money'
import { percentChange } from '@/lib/period'
import { cn } from '@/lib/utils'
import { loadConnectionSetup } from '@/server/connection-setup'
import { loadMoney, type MoneyMovements } from '@/server/money'
import { loadMoneyBreakdown } from '@/server/money-breakdown'
import { loadMoneyCredits } from '@/server/money-credits'

const GATEWAYS = {
  stripe: 'Stripe',
  asaas: 'Asaas',
  abacatepay: 'AbacatePay',
  paddle: 'Paddle',
  revenuecat: 'RevenueCat',
  'app-store-connect': 'App Store',
}

import { AreaProductsPage } from './area-start'
import { AccountProducts, MoneyStartView } from './area-start-accounts'
import { MoneyBreakdownCards } from './money-breakdown'
import { MoneyCreditsCard } from './money-credits'
import { MoneyHealthCards, UnseenPaymentsCard } from './money-health'
import { MoneySources } from './money-sources'
import { PeriodNav } from './period-nav'
/**
 * Money, as closed in the Money canvas: revenue, MRR, new subscriptions,
 * churn and failed payments on top, the chart, every product with its
 * failures now, and the latest payments live. Totals are in the
 * organization's currency, each payment converted at its day's rate.
 */
export async function MoneyView({
  orgId,
  projectIds,
  path,
  scope,
  state,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/money", "/g/<slug>/money", "/p/<slug>/money". */
  path: string
  /** For the browser's requests: `all`, `g:<slug>` or `p:<slug>`. */
  scope: string
  state: MoneyState
  group?: string
  product?: { name: string; slug: string }
}) {
  // The cards below the fold read on their own; start them now, next to the
  // page's own reads, instead of after them.
  const breakdown = loadMoneyBreakdown(orgId, projectIds, state)
  const credits = loadMoneyCredits(orgId, projectIds, state)
  breakdown.catch(() => {})
  credits.catch(() => {})
  const [data, t, locale] = await Promise.all([
    loadMoney(orgId, projectIds, state),
    getTranslations('moneyArea'),
    getLocale(),
  ])
  const tDepth = await getTranslations('moneyDepth')
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null, digits = 1) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)}%`
  const several = data.projects.length > 1

  if (data.connected === 0) {
    const setup = await loadConnectionSetup(orgId, data.projects, 'money')
    const [first] = setup
    if (product && first) return <MoneyStartView product={product} setup={first} />
    return (
      <AreaProductsPage
        title={t('title')}
        intro={
          group
            ? t('introGroup', { group, currency: data.currency })
            : t('intro', { currency: data.currency })
        }
      >
        <AccountProducts area="money" setup={setup} folded={false} />
      </AreaProductsPage>
    )
  }

  const change = (now: number, before: number) => {
    const c = percentChange(now, before)
    return c === null || c === 0 ? null : { c, text: `${c > 0 ? '↑' : '↓'} ${Math.abs(c)}%` }
  }
  const points = (now: number | null, before: number | null) => {
    const p = pointsBetween(now, before)
    return p === null || p === 0
      ? null
      : { c: p, text: `${p > 0 ? '↑' : '↓'} ${Math.abs(p)} ${t('pts')}`, points: true }
  }

  type TileId = MoneyMetric | 'started' | 'churn' | 'failed' | 'buyers' | 'returning' | 'ticket'
  const tiles: {
    id: TileId
    value: string
    delta: { c: number; text: string; points?: boolean } | null
    /** True when up is bad (churn, failures). */
    upIsBad?: boolean
    note?: string
  }[] = []
  const share = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null)
  tiles.push({
    id: 'revenue',
    value: money(data.totals.revenue),
    delta: change(data.totals.revenue, data.previous.revenue),
    note:
      [
        data.model === 'mixed' && data.totals.oneOffRevenue > 0
          ? t('tiles.split', {
              recurring: money(data.totals.revenue - data.totals.oneOffRevenue),
              oneOff: money(data.totals.oneOffRevenue),
            })
          : data.totals.refunded > 0
            ? t('tiles.refunded', { amount: money(data.totals.refunded) })
            : '',
        data.totals.tax > 0 ? t('tiles.tax', { amount: money(data.totals.tax) }) : '',
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
  })
  if (data.model === 'oneOff') {
    tiles.push(
      {
        id: 'buyers',
        value: new Intl.NumberFormat(locale).format(data.totals.buyers),
        delta: change(data.totals.buyers, data.previous.buyers),
      },
      {
        id: 'returning',
        value: pct(share(data.totals.returning, data.totals.buyers), 0),
        delta: points(
          share(data.totals.returning, data.totals.buyers),
          share(data.previous.returning, data.previous.buyers),
        ),
        note:
          data.totals.buyers > 0
            ? t('tiles.returningNote', {
                returning: data.totals.returning,
                buyers: data.totals.buyers,
              })
            : undefined,
      },
      {
        id: 'ticket',
        value: data.totals.ticket === null ? '–' : money(data.totals.ticket),
        delta:
          data.totals.ticket === null || data.previous.ticket === null
            ? null
            : change(data.totals.ticket, data.previous.ticket),
      },
    )
  } else {
    tiles.push(
      {
        id: 'mrr',
        value: money(data.totals.mrr),
        delta: change(data.totals.mrr, data.previous.mrr),
      },
      {
        id: 'started',
        value: new Intl.NumberFormat(locale).format(data.totals.started),
        delta: change(data.totals.started, data.previous.started),
      },
      {
        id: 'churn',
        value: pct(data.totals.churn),
        delta: points(data.totals.churn, data.previous.churn),
        upIsBad: true,
        note:
          data.movements && data.movements.involuntary > 0
            ? t('tiles.churnInvoluntary', { amount: money(data.movements.involuntary) })
            : undefined,
      },
    )
  }
  tiles.push({
    id: 'failed',
    value: pct(data.totals.failed),
    delta: points(data.totals.failed, data.previous.failed),
    upIsBad: true,
    note:
      data.failingNow && several
        ? t('tiles.failingNow', {
            product: data.failingNow.name,
            share: pct(data.failingNow.share, 0),
          })
        : undefined,
  })
  // Revenue and MRR switch the chart; with one-off sales only, revenue is the chart.
  const switches = data.model === 'oneOff' ? new Set<TileId>() : new Set<TileId>(['revenue', 'mrr'])

  const digits = digitsOf(data.currency)
  const major = (minor: number) => minor / 10 ** digits
  const offset = data.previousSeries.length - data.series.length
  const chartPoints = data.series.map((p, i) => ({
    at: p.at.toISOString(),
    current: major(p[data.metric]),
    previous:
      data.previousSeries[i + offset] !== undefined
        ? major((data.previousSeries[i + offset] as (typeof data.series)[number])[data.metric])
        : null,
  }))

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
          {data.model === 'oneOff' && (
            <p className="text-sm text-muted-foreground">{t('model.oneOff')}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {product && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/p/${product.slug}/money/setup`}>{t('setUp')}</Link>
            </Button>
          )}
          <PeriodNav
            choice={state.period}
            href={(period) => moneyHref(path, state, { period })}
            timeZone={data.timeZone}
          />
          <Button asChild variant="outline" size="sm">
            <Link href={moneyHref(`${path}/depth`, state, {})}>{tDepth('open')}</Link>
          </Button>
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

      <section
        aria-label={t('tiles.label')}
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5"
      >
        {tiles.map((tile) => {
          const good = tile.delta ? (tile.upIsBad ? tile.delta.c < 0 : tile.delta.c > 0) : false
          const body = (
            <>
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                {t(`tiles.${tile.id}`)}
                {(tile.id === 'mrr' || tile.id === 'churn' || tile.id === 'returning') && (
                  <InfoTip label={t(`tiles.${tile.id}InfoLabel`)} title={t(`tiles.${tile.id}`)}>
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
                        : t('change', { change: tile.delta.c })}
                    </span>
                  </span>
                )}
              </span>
              {tile.note && <span className="text-xs text-muted-foreground">{tile.note}</span>}
            </>
          )
          return (tile.id === 'revenue' || tile.id === 'mrr') && switches.has(tile.id) ? (
            <Link
              key={tile.id}
              href={moneyHref(path, state, { metric: tile.id })}
              aria-current={tile.id === data.metric ? 'true' : undefined}
              className={cn(
                'flex flex-col gap-1 rounded-xl border bg-card p-4 hover:border-brand focus-visible:border-brand',
                tile.id === data.metric ? 'border-brand ring-1 ring-brand' : 'border-border',
              )}
            >
              {body}
            </Link>
          ) : (
            <div
              key={tile.id}
              className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4"
            >
              {body}
            </div>
          )
        })}
      </section>

      <MetricChart
        metrics={[
          {
            id: data.metric,
            label: t(`tiles.${data.metric}`),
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
        bucket={data.period.bucket}
        span={data.period.span}
      />

      {data.movements && (data.movements.start > 0 || data.movements.end > 0) && (
        <MrrMovements movements={data.movements} money={money} locale={locale} />
      )}

      <MoneyHealthCards
        health={data.health}
        money={money}
        locale={locale}
        timeZone={data.timeZone}
      />

      <UnseenPaymentsCard
        unseen={data.unseen}
        money={(minor, currency) => formatMoney(minor, currency, locale)}
        locale={locale}
        timeZone={data.timeZone}
        several={several}
        gateways={GATEWAYS}
      />

      <Suspense fallback={null}>
        <MoneyBreakdownCards
          orgId={orgId}
          projectIds={projectIds}
          state={state}
          locale={locale}
          loading={breakdown}
        />
      </Suspense>

      <Suspense fallback={null}>
        <MoneyCreditsCard
          orgId={orgId}
          projectIds={projectIds}
          state={state}
          locale={locale}
          several={several}
          loading={credits}
        />
      </Suspense>

      <div className={cn('grid gap-6', several && 'lg:grid-cols-[minmax(0,1fr)_24rem]')}>
        {several && (
          <Card className="min-w-0">
            <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
              <CardTitle>
                <h2 className="text-base font-semibold">{t('table.title')}</h2>
              </CardTitle>
              <Link
                href={path.replace(/money$/, 'costs')}
                className="text-xs text-brand underline underline-offset-2"
              >
                {t('table.margin')}
              </Link>
            </CardHeader>
            <CardContent>
              <Table scrollLabel={t('table.title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('table.product')}</TableHead>
                    {data.model !== 'recurring' && (
                      <TableHead className="text-right">{t('table.revenue')}</TableHead>
                    )}
                    {data.model === 'oneOff' ? (
                      <>
                        <TableHead className="text-right">{t('table.today')}</TableHead>
                        <TableHead className="text-right">{t('table.buyers')}</TableHead>
                        <TableHead className="text-right">{t('table.returning')}</TableHead>
                        <TableHead className="text-right">{t('table.failedNow')}</TableHead>
                      </>
                    ) : (
                      <>
                        <TableHead className="text-right">{t('table.mrr')}</TableHead>
                        <TableHead className="text-right">{t('table.change')}</TableHead>
                        <TableHead className="text-right">{t('table.today')}</TableHead>
                        <TableHead className="text-right">{t('table.paying')}</TableHead>
                        <TableHead className="text-right">{t('table.failedNow')}</TableHead>
                        <TableHead className="text-right">{t('table.churn')}</TableHead>
                      </>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.byProduct.map((row) => (
                    <TableRow key={row.project.id}>
                      <TableCell className="font-medium">
                        <PeriodLink
                          href={`/p/${row.project.slug}/money`}
                          className="hover:underline"
                        >
                          {row.project.name}
                        </PeriodLink>
                      </TableCell>
                      {row.connected ? (
                        <>
                          {data.model !== 'recurring' && (
                            <TableCell className="text-right tabular-nums">
                              {money(row.revenue)}
                            </TableCell>
                          )}
                          {data.model === 'oneOff' ? (
                            <>
                              <TableCell className="text-right tabular-nums">
                                {money(row.today)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {new Intl.NumberFormat(locale).format(row.buyers)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {pct(share(row.returning, row.buyers), 0)}
                              </TableCell>
                              <TableCell
                                className={cn(
                                  'text-right tabular-nums',
                                  (row.failedNow ?? 0) >= 20 && 'font-semibold text-error',
                                )}
                              >
                                {pct(row.failedNow, 0)}
                              </TableCell>
                            </>
                          ) : (
                            <>
                              <TableCell className="text-right tabular-nums">
                                {row.mrr > 0 ? money(row.mrr) : '–'}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {row.mrrChange === null
                                  ? '–'
                                  : `${row.mrrChange > 0 ? '+' : row.mrrChange < 0 ? '−' : ''}${Math.abs(row.mrrChange)}%`}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {money(row.today)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {row.model === 'oneOff'
                                  ? '–'
                                  : new Intl.NumberFormat(locale).format(row.paying)}
                              </TableCell>
                              <TableCell
                                className={cn(
                                  'text-right tabular-nums',
                                  (row.failedNow ?? 0) >= 20 && 'font-semibold text-error',
                                )}
                              >
                                {pct(row.failedNow, 0)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {pct(row.churn)}
                              </TableCell>
                            </>
                          )}
                        </>
                      ) : (
                        <TableCell
                          colSpan={
                            (data.model === 'oneOff' ? 4 : 6) + (data.model === 'recurring' ? 0 : 1)
                          }
                          className="text-right text-sm"
                        >
                          <Link
                            href={`/p/${row.project.slug}/money/setup`}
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
        )}
        <Card className="h-fit">
          <CardContent>
            <LatestPayments
              initial={data.latest.map((p) => ({ ...p, at: p.at.toISOString() }))}
              scope={scope}
              several={several}
              locale={locale}
              timeZone={data.timeZone}
              labels={{
                title: t('latest.title'),
                live: t('latest.live'),
                empty: t('latest.empty'),
                tax: t.raw('latest.tax') as string,
                newPayments: t('latest.newPayments'),
                status: {
                  paid: t('status.paid'),
                  failed: t('status.failed'),
                  refunded: t('status.refunded'),
                  pending: t('status.pending'),
                  overdue: t('status.overdue'),
                  canceled: t('status.canceled'),
                },
                gateways: GATEWAYS,
              }}
            />
          </CardContent>
        </Card>
      </div>
      {product && projectIds?.[0] && (
        <MoneySources orgId={orgId} product={{ id: projectIds[0], ...product }} />
      )}
    </div>
  )
}

/**
 * How MRR went from the start of the period to its end, per customer: what
 * came in (new, reactivated, expansion) and what went out (contraction,
 * churn, with the part lost to failed payments).
 */
async function MrrMovements({
  movements: m,
  money,
  locale,
}: {
  movements: MoneyMovements
  money: (minor: number) => string
  locale: string
}) {
  const t = await getTranslations('moneyArea.movements')
  const count = (n: number) =>
    t('customers', { count: n, n: new Intl.NumberFormat(locale).format(n) })
  const rows: {
    id: string
    label: string
    amount: number
    sign: '+' | '−'
    customers: number
    note?: string
  }[] = [
    { id: 'new', label: t('new'), amount: m.newMrr, sign: '+', customers: m.customers.new },
    {
      id: 'reactivation',
      label: t('reactivation'),
      amount: m.reactivation,
      sign: '+',
      customers: m.customers.reactivated,
    },
    {
      id: 'expansion',
      label: t('expansion'),
      amount: m.expansion,
      sign: '+',
      customers: m.customers.expanded,
    },
    {
      id: 'contraction',
      label: t('contraction'),
      amount: m.contraction,
      sign: '−',
      customers: m.customers.contracted,
    },
    {
      id: 'churn',
      label: t('churn'),
      amount: m.churn,
      sign: '−',
      customers: m.customers.churned,
      note:
        m.churn > 0
          ? t('churnSplit', {
              voluntary: money(m.churn - m.involuntary),
              involuntary: money(m.involuntary),
            })
          : undefined,
    },
  ]
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <div className="contents">
            <dt className="text-muted-foreground">{t('start')}</dt>
            <dd className="text-right font-medium tabular-nums sm:col-span-2">{money(m.start)}</dd>
          </div>
          {rows.map((row) => (
            <div key={row.id} className="contents">
              <dt>
                {row.label}
                {row.note && (
                  <span className="block text-xs text-muted-foreground">{row.note}</span>
                )}
              </dt>
              <dd
                className={cn(
                  'text-right tabular-nums',
                  row.amount > 0 && (row.sign === '+' ? 'text-ok' : 'text-error'),
                )}
              >
                {row.amount > 0 ? `${row.sign} ${money(row.amount)}` : money(0)}
              </dd>
              <dd className="hidden text-right text-muted-foreground tabular-nums sm:block">
                {row.customers > 0 ? count(row.customers) : ''}
              </dd>
            </div>
          ))}
          <div className="contents">
            <dt className="border-t border-border pt-2 font-medium">{t('end')}</dt>
            <dd className="border-t border-border pt-2 text-right font-semibold tabular-nums sm:col-span-2">
              {money(m.end)}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  )
}
