import { ArrowLeftIcon, BuildingIcon, MoonIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { MetricSeriesChart } from '@/components/metric-series-chart'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { daysBetween } from '@/lib/costs'
import { type CustomersState, customerHref, customersHref } from '@/lib/customers'
import { formatMoney } from '@/lib/money'
import { usageEventHref } from '@/lib/usage-event'
import { cn } from '@/lib/utils'
import { ACCOUNT_WINDOW_DAYS, INACTIVE_DAYS, loadCustomer, loadCustomers } from '@/server/customers'
import { PeriodNav } from './period-nav'

interface Product {
  id: string
  name: string
  slug: string
}

const DOCS = 'https://docs.octadash.com/use/customers'

function InactiveBadge({ label }: { label: string }) {
  return (
    <Badge variant="outline" className="gap-1">
      <MoonIcon aria-hidden />
      {label}
    </Badge>
  )
}

/**
 * Accounts of one product: each customer the app names, with what it did,
 * what broke for it and what it paid and cost in the period. Inactive ones
 * (seen in the last 90 days, quiet for 14) are marked and can be listed alone.
 */
export async function CustomersView({
  orgId,
  product,
  state,
}: {
  orgId: string
  product: Product
  state: CustomersState
}) {
  const [data, t, locale, format] = await Promise.all([
    loadCustomers(orgId, product, { period: state.period }),
    getTranslations('customers'),
    getLocale(),
    getFormatter(),
  ])
  const now = new Date()
  const path = `/p/${product.slug}/usage/customers`
  const number = new Intl.NumberFormat(locale)
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}%`
  const rows = state.inactive ? data.accounts.filter((a) => a.inactive) : data.accounts

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <Link
            href={`/p/${product.slug}/usage`}
            className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
            {t('back')}
          </Link>
          <h1 className="flex items-center gap-2 font-display text-3xl font-semibold">
            {t('title')}
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info', { days: INACTIVE_DAYS, window: ACCOUNT_WINDOW_DAYS })}
            </InfoTip>
          </h1>
          <p className="text-sm text-muted-foreground">
            {t('intro', { product: product.name, currency: data.currency })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodNav
            choice={state.period}
            href={(period) => customersHref(path, state, { period })}
            timeZone={data.timeZone}
            periods="costs"
          />
          <nav aria-label={t('show')} className="flex gap-1">
            <Button asChild size="sm" variant={state.inactive ? 'ghost' : 'secondary'}>
              <Link
                href={customersHref(path, state, { inactive: false })}
                aria-current={state.inactive ? undefined : 'page'}
              >
                {t('all', { count: data.accounts.length })}
              </Link>
            </Button>
            <Button asChild size="sm" variant={state.inactive ? 'secondary' : 'ghost'}>
              <Link
                href={customersHref(path, state, { inactive: true })}
                aria-current={state.inactive ? 'page' : undefined}
              >
                {t('inactiveTab', { count: data.inactive })}
              </Link>
            </Button>
          </nav>
        </div>
      </div>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}

      {data.accounts.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BuildingIcon />
            </EmptyMedia>
            <EmptyTitle>
              <h2>{t('emptyTitle')}</h2>
            </EmptyTitle>
            <EmptyDescription>{t('emptyBody')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <a href={DOCS} className="text-sm text-brand underline underline-offset-2">
              {t('emptyDocs')}
            </a>
          </EmptyContent>
        </Empty>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t('noInactive', { days: INACTIVE_DAYS })}
        </p>
      ) : (
        <Card className="gap-0 py-0">
          <CardHeader className="border-b py-4">
            <CardTitle>
              <h2 className="text-sm font-semibold">
                {state.inactive ? t('inactiveTitle') : t('listTitle')}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0">
            <Table scrollLabel={t('listTitle')}>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">{t('account')}</TableHead>
                  <TableHead className="text-right">{t('events')}</TableHead>
                  <TableHead className="text-right">{t('people')}</TableHead>
                  <TableHead className="text-right">{t('errors')}</TableHead>
                  <TableHead>{t('lastSeen')}</TableHead>
                  <TableHead className="text-right">{t('revenue')}</TableHead>
                  <TableHead className="text-right">{t('cost')}</TableHead>
                  <TableHead className="pr-6 text-right">{t('margin')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="pl-6">
                      <span className="flex flex-col items-start gap-0.5">
                        <Link
                          href={customerHref(product.slug, row.id, state.period)}
                          className="font-medium hover:underline"
                        >
                          {row.name ?? row.id}
                        </Link>
                        {row.name && (
                          <span className="text-xs text-muted-foreground">{row.id}</span>
                        )}
                        {row.inactive && <InactiveBadge label={t('inactive')} />}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(row.events)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(row.people)}
                    </TableCell>
                    <TableCell
                      className={cn('text-right tabular-nums', row.errors > 0 && 'text-error')}
                    >
                      {number.format(row.errors)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {row.lastSeen ? format.relativeTime(row.lastSeen, now) : '–'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.revenue !== 0 ? money(row.revenue) : '–'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.cost !== 0 ? money(row.cost) : '–'}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'pr-6 text-right tabular-nums',
                        row.profit < 0 && 'font-semibold text-error',
                      )}
                    >
                      {pct(row.margin)}
                      {row.profit < 0 && (
                        <span className="block text-xs font-medium">{t('loss')}</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

/**
 * One account: what it did day by day, its events, the errors that hit it,
 * and what it paid and cost, the same numbers as Costs.
 */
export async function CustomerView({
  orgId,
  product,
  account,
  state,
}: {
  orgId: string
  product: Product
  account: string
  state: CustomersState
}) {
  const [data, t, locale, format] = await Promise.all([
    loadCustomer(orgId, product, account, { period: state.period }),
    getTranslations('customers'),
    getLocale(),
    getFormatter(),
  ])
  const now = new Date()
  const a = data.account
  const number = new Intl.NumberFormat(locale)
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}%`
  const byDay = new Map(data.days.map((d) => [d.day, d]))
  const days = daysBetween(data.period.from, data.period.to)
  const point = (pick: 'events' | 'errors') =>
    days.map((day) => ({ at: `${day}T12:00:00Z`, value: byDay.get(day)?.[pick] ?? 0 }))
  const eventHref = (event: string) =>
    usageEventHref(
      `/p/${product.slug}/usage/event`,
      {
        period: state.period,
        source: null,
        name: event,
        by: null,
        filters: [{ property: '$customer', op: 'is', value: a.id }],
      },
      {},
    )
  const tiles: { id: string; value: string; bad?: boolean; note?: string }[] = [
    { id: 'events', value: number.format(a.events) },
    { id: 'people', value: number.format(a.people) },
    { id: 'errors', value: number.format(a.errors), bad: a.errors > 0 },
    {
      id: 'revenue',
      value: a.revenue !== 0 ? money(a.revenue) : '–',
      note: a.revenue === 0 ? t('noRevenue') : undefined,
    },
    {
      id: 'cost',
      value: a.cost !== 0 ? money(a.cost) : '–',
      note: a.cost === 0 ? t('noCost') : undefined,
    },
    { id: 'margin', value: pct(a.margin), bad: a.profit < 0 },
  ]
  const nothing = a.events === 0 && a.errors === 0 && a.revenue === 0 && a.cost === 0

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            href={customersHref(`/p/${product.slug}/usage/customers`, state)}
            className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
            {t('backToList')}
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 font-display text-3xl font-semibold">
            <span className="break-all">{a.name ?? a.id}</span>
            {a.inactive && <InactiveBadge label={t('inactive')} />}
          </h1>
          <p className="text-sm text-muted-foreground">
            {a.name ? t('idLine', { id: a.id, product: product.name }) : product.name}
            {' · '}
            {a.lastSeen
              ? t('lastSeenLine', { when: format.relativeTime(a.lastSeen, now) })
              : t('neverSeen', { window: ACCOUNT_WINDOW_DAYS })}
          </p>
        </div>
        <PeriodNav
          choice={state.period}
          href={(period) => customerHref(product.slug, a.id, period)}
          timeZone={data.timeZone}
          periods="costs"
        />
      </div>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}

      {a.inactive && (
        <p role="status" className="rounded-lg border p-3 text-sm">
          {t('inactiveNote', { days: INACTIVE_DAYS })}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map((tile) => (
          <div key={tile.id} className="rounded-lg border p-4">
            <dt className="text-sm text-muted-foreground">{t(tile.id)}</dt>
            <dd
              className={cn(
                'font-display text-2xl font-semibold tabular-nums',
                tile.bad && 'text-error',
              )}
            >
              {tile.value}
            </dd>
            {tile.note && <dd className="text-xs text-muted-foreground">{tile.note}</dd>}
          </div>
        ))}
      </dl>

      {nothing ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t('quietPeriod')}
        </p>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="text-sm font-semibold">{t('byDay')}</h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <MetricSeriesChart
                lines={[
                  { label: t('events'), points: point('events') },
                  { label: t('errors'), points: point('errors') },
                ]}
                unit=""
                locale={locale}
                timeZone={data.timeZone}
                long
                labels={{
                  asChart: t('asChart'),
                  asTable: t('asTable'),
                  time: t('day'),
                  title: t('byDay'),
                }}
              />
            </CardContent>
          </Card>

          <div className="grid gap-6 xl:grid-cols-2">
            <Card className="gap-0 py-0">
              <CardHeader className="border-b py-4">
                <CardTitle>
                  <h2 className="text-sm font-semibold">{t('eventsTitle')}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0">
                {data.events.length === 0 ? (
                  <p className="p-6 text-sm text-muted-foreground">{t('noEvents')}</p>
                ) : (
                  <Table scrollLabel={t('eventsTitle')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="pl-6">{t('event')}</TableHead>
                        <TableHead className="text-right">{t('count')}</TableHead>
                        <TableHead className="text-right">{t('people')}</TableHead>
                        <TableHead className="pr-6">{t('last')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.events.map((e) => (
                        <TableRow key={e.event}>
                          <TableCell className="pl-6 font-mono text-sm">
                            <Link href={eventHref(e.event)} className="hover:underline">
                              {e.event}
                            </Link>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number.format(e.count)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number.format(e.people)}
                          </TableCell>
                          <TableCell className="pr-6 text-sm">
                            {e.last ? format.relativeTime(e.last, now) : '–'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card className="gap-0 py-0">
              <CardHeader className="border-b py-4">
                <CardTitle>
                  <h2 className="flex items-center gap-2 text-sm font-semibold">
                    {t('issuesTitle')}
                    <InfoTip label={t('issuesInfoLabel')} title={t('issuesTitle')}>
                      {t('issuesInfo')}
                    </InfoTip>
                  </h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="px-0">
                {data.issues.length === 0 ? (
                  <p className="p-6 text-sm text-muted-foreground">{t('noIssues')}</p>
                ) : (
                  <Table scrollLabel={t('issuesTitle')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="pl-6">{t('issue')}</TableHead>
                        <TableHead className="text-right">{t('count')}</TableHead>
                        <TableHead className="pr-6">{t('last')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.issues.map((i) => (
                        <TableRow key={i.id}>
                          <TableCell className="max-w-md pl-6">
                            <Link
                              href={`/p/${product.slug}/errors/${i.id}`}
                              className="flex flex-col hover:underline"
                            >
                              <span className="font-medium">{i.type || t('unknownIssue')}</span>
                              <span className="truncate text-xs text-muted-foreground">
                                {i.value}
                              </span>
                            </Link>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number.format(i.count)}
                          </TableCell>
                          <TableCell className="pr-6 text-sm">
                            {i.last ? format.relativeTime(i.last, now) : '–'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  )
}
