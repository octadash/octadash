import type { Amount, EcommerceBreakdownRow } from '@octadash/db'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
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
import { formatAmount, percentOf, STORE_PERIODS, storePeriod } from '@/lib/ecommerce'
import { services } from '@/server/context'
import { requireOrg } from '@/server/session'
import { loadStore } from '@/server/store'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sales')
  return { title: `${t('title')} · Octadash` }
}

/**
 * Store sales of one product, from the standard ecommerce events: revenue per
 * currency, orders, the steps of the visits and where they stop, conversion by
 * channel and device, what sells and the coupons used.
 */
export default async function SalesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { slug } = await params
  const days = storePeriod((await searchParams).days)
  const { org } = await requireOrg()
  const project = await getProjectBySlug(services().db, org.id, slug)
  if (!project) notFound()
  const [t, tTraffic, locale, data] = await Promise.all([
    getTranslations('sales'),
    getTranslations('traffic.values'),
    getLocale(),
    loadStore(org.id, [project.id], days),
  ])
  const base = `/p/${project.slug}/usage`
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/send-data/ecommerce`
  const money = (a: Amount) => formatAmount(a.value, a.currency, locale)
  const amounts = (list: Amount[]) => (list.length ? list.map(money).join(' · ') : '–')
  const pct = (part: number, whole: number) => {
    const value = percentOf(part, whole)
    return value === null ? '–' : `${value.toLocaleString(locale)}%`
  }
  const { summary, funnel } = data
  const nothing = summary.orders === 0 && funnel.viewed + funnel.carted + funnel.checkout === 0
  const noCurrency = summary.revenue.some((r) => !r.currency)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={base} className="text-sm text-muted-foreground">
          ← {t('back')}
        </Link>
        <h1 className="flex items-center gap-1 font-display text-3xl font-semibold">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h1>
        <p className="text-sm text-muted-foreground">
          {t('intro', { product: project.name, days })}
        </p>
      </div>

      <nav aria-label={t('period')} className="flex gap-2">
        {STORE_PERIODS.map((d) => (
          <Button key={d} asChild size="sm" variant={d === days ? 'default' : 'outline'}>
            <Link href={`${base}/sales?days=${d}`} aria-current={d === days ? 'page' : undefined}>
              {t('lastDays', { days: d })}
            </Link>
          </Button>
        ))}
      </nav>

      {nothing ? (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="font-display text-lg font-semibold">{t('empty.title')}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">{t('empty.body')}</p>
            <ul className="flex flex-col gap-1">
              {(['view', 'cart', 'checkout', 'purchase'] as const).map((step) => (
                <li key={step}>
                  <span className="font-medium">{t(`steps.${step}`)}</span>{' '}
                  <span className="font-mono text-xs text-muted-foreground">
                    {t(`empty.events.${step}`)}
                  </span>
                </li>
              ))}
            </ul>
            <Button asChild size="sm" variant="outline" className="self-start">
              <a href={docs} target="_blank" rel="noreferrer">
                {t('empty.docs')}
              </a>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              title={t('revenue.title')}
              info={t('revenue.info')}
              infoLabel={t('revenue.infoLabel')}
              lines={summary.revenue.map((r) => money(r))}
              empty={t('none')}
              note={
                summary.refunds.orders > 0
                  ? t('revenue.refunds', {
                      count: summary.refunds.orders,
                      amount: amounts(summary.refunds.amounts),
                    })
                  : noCurrency
                    ? t('revenue.noCurrency')
                    : undefined
              }
            />
            <Stat
              title={t('orders.title')}
              info={t('orders.info')}
              infoLabel={t('orders.infoLabel')}
              lines={[summary.orders.toLocaleString(locale)]}
              empty={t('none')}
            />
            <Stat
              title={t('average.title')}
              info={t('average.info')}
              infoLabel={t('average.infoLabel')}
              lines={summary.revenue.map((r) => money({ currency: r.currency, value: r.average }))}
              empty={t('none')}
            />
            <Stat
              title={t('repeat.title')}
              info={t('repeat.info')}
              infoLabel={t('repeat.infoLabel')}
              lines={[pct(summary.repeatBuyers, summary.buyers)]}
              empty={t('none')}
              note={t('repeat.of', { repeat: summary.repeatBuyers, buyers: summary.buyers })}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                  {t('funnel.title')}
                  <InfoTip label={t('funnel.infoLabel')} title={t('funnel.title')}>
                    {t('funnel.info')}
                  </InfoTip>
                </h2>
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                {t('funnel.visits', { visits: funnel.visits })}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <ol className="flex flex-col gap-3">
                {(
                  [
                    ['view', funnel.viewed],
                    ['cart', funnel.carted],
                    ['checkout', funnel.checkout],
                    ['purchase', funnel.purchased],
                  ] as const
                ).map(([step, count]) => (
                  <li key={step} className="flex flex-col gap-1">
                    <div className="flex justify-between text-sm">
                      <span>{t(`steps.${step}`)}</span>
                      <span className="tabular-nums">
                        {count.toLocaleString(locale)} · {pct(count, funnel.visits)}
                      </span>
                    </div>
                    <Progress
                      value={percentOf(count, funnel.visits) ?? 0}
                      aria-label={t('funnel.shareOf', { step: t(`steps.${step}`) })}
                    />
                  </li>
                ))}
              </ol>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="font-display text-2xl font-semibold tabular-nums">
                    {funnel.abandonedCarts.toLocaleString(locale)}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {t('funnel.abandonedCarts', {
                      share: pct(funnel.abandonedCarts, funnel.carted),
                    })}
                  </p>
                </div>
                <div>
                  <p className="font-display text-2xl font-semibold tabular-nums">
                    {funnel.abandonedCheckouts.toLocaleString(locale)}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {t('funnel.abandonedCheckouts', {
                      share: pct(funnel.abandonedCheckouts, funnel.checkout),
                    })}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Conversion
              title={t('byChannel')}
              caption={t('byChannelCaption', { product: project.name })}
              column={t('channel')}
              rows={data.channels}
              label={(v) =>
                v ? (tTraffic.has(`channel.${v}`) ? tTraffic(`channel.${v}`) : v) : t('unknown')
              }
              t={{
                visits: t('visits'),
                bought: t('bought'),
                conversion: t('conversion'),
                none: t('noVisits'),
              }}
              pct={pct}
            />
            <Conversion
              title={t('byDevice')}
              caption={t('byDeviceCaption', { product: project.name })}
              column={t('device')}
              rows={data.devices}
              label={(v) =>
                v ? (tTraffic.has(`device.${v}`) ? tTraffic(`device.${v}`) : v) : t('unknown')
              }
              t={{
                visits: t('visits'),
                bought: t('bought'),
                conversion: t('conversion'),
                none: t('noVisits'),
              }}
              pct={pct}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                  {t('products.title')}
                  <InfoTip label={t('products.infoLabel')} title={t('products.title')}>
                    {t('products.info')}
                  </InfoTip>
                </h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.products.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('products.none')}</p>
              ) : (
                <Table scrollLabel={t('products.title')}>
                  <caption className="sr-only">
                    {t('products.caption', { product: project.name })}
                  </caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('products.product')}</TableHead>
                      <TableHead className="text-right">{t('products.views')}</TableHead>
                      <TableHead className="text-right">{t('products.orders')}</TableHead>
                      <TableHead className="text-right">{t('products.units')}</TableHead>
                      <TableHead className="text-right">{t('products.revenue')}</TableHead>
                      <TableHead className="text-right">{t('conversion')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.products.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell>
                          <span className="font-medium">{p.name || p.id}</span>
                          {p.name && p.name !== p.id && (
                            <span className="block font-mono text-xs text-muted-foreground">
                              {p.id}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {p.views.toLocaleString(locale)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {p.orders.toLocaleString(locale)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {p.units.toLocaleString(locale)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {amounts(p.revenue)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {pct(p.orders, p.views)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
                  {t('coupons.title')}
                  <InfoTip label={t('coupons.infoLabel')} title={t('coupons.title')}>
                    {t('coupons.info')}
                  </InfoTip>
                </h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.coupons.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('coupons.none')}</p>
              ) : (
                <Table scrollLabel={t('coupons.title')}>
                  <caption className="sr-only">
                    {t('coupons.caption', { product: project.name })}
                  </caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('coupons.code')}</TableHead>
                      <TableHead className="text-right">{t('coupons.orders')}</TableHead>
                      <TableHead className="text-right">{t('coupons.revenue')}</TableHead>
                      <TableHead className="text-right">{t('coupons.discount')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.coupons.map((c) => (
                      <TableRow key={c.coupon}>
                        <TableCell className="font-mono text-xs">{c.coupon}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {c.orders.toLocaleString(locale)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {amounts(c.revenue)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {amounts(c.discount)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}

function Stat({
  title,
  info,
  infoLabel,
  lines,
  empty,
  note,
}: {
  title: string
  info: string
  infoLabel: string
  lines: string[]
  empty: string
  note?: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-1 text-sm font-medium text-muted-foreground">
            {title}
            <InfoTip label={infoLabel} title={title}>
              {info}
            </InfoTip>
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {lines.length === 0 ? (
          <p className="font-display text-2xl font-semibold">{empty}</p>
        ) : (
          lines.map((line) => (
            <p key={line} className="font-display text-2xl font-semibold tabular-nums">
              {line}
            </p>
          ))
        )}
        {note && <p className="text-sm text-muted-foreground">{note}</p>}
      </CardContent>
    </Card>
  )
}

function Conversion({
  title,
  caption,
  column,
  rows,
  label,
  t,
  pct,
}: {
  title: string
  caption: string
  column: string
  rows: EcommerceBreakdownRow[]
  label: (value: string) => string
  t: { visits: string; bought: string; conversion: string; none: string }
  pct: (part: number, whole: number) => string
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="font-display text-lg font-semibold">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.none}</p>
        ) : (
          <Table scrollLabel={title}>
            <caption className="sr-only">{caption}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>{column}</TableHead>
                <TableHead className="text-right">{t.visits}</TableHead>
                <TableHead className="text-right">{t.bought}</TableHead>
                <TableHead className="text-right">{t.conversion}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.value}>
                  <TableCell>{label(r.value)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.visits}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.purchased}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {pct(r.purchased, r.visits)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
