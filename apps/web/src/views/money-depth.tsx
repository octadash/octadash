import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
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
import { formatMoney, type MoneyState, moneyHref } from '@/lib/money'
import { loadMoneyDepth } from '@/server/money-depth'
import { PeriodNav, periodWords } from './period-nav'

const METHODS = [
  'card',
  'pix',
  'boleto',
  'paypal',
  'apple_pay',
  'google_pay',
  'link',
  'app_store',
  'play_store',
  'amazon',
  'promotional',
]

/**
 * Money in depth: NRR, GRR, ARPU and LTV, what each payment method costs in
 * fees, how much of the revenue a few customers make, and revenue cohorts.
 * A page under Money, for every product, a group or one product.
 */
export async function MoneyDepthView({
  orgId,
  projectIds,
  path,
  state,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** The Money page this hangs from: "/all/money", "/g/<slug>/money", "/p/<slug>/money". */
  path: string
  state: MoneyState
  group?: string
  product?: { name: string; slug: string }
}) {
  const [data, t, locale] = await Promise.all([
    loadMoneyDepth(orgId, projectIds, state),
    getTranslations('moneyDepth'),
    getLocale(),
  ])
  const words = await periodWords(data.period, data.timeZone)
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null, digits = 1) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)}%`
  const count = (n: number) => new Intl.NumberFormat(locale).format(n)
  const monthName = (month: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(`${month}-01T12:00:00Z`),
    )
  const methodName = (method: string) =>
    method === ''
      ? t('methods.unknown')
      : METHODS.includes(method)
        ? t(`methods.${method}`)
        : method

  const r = data.retention
  const tiles = r
    ? ([
        { id: 'nrr', value: pct(r.nrr) },
        { id: 'grr', value: pct(r.grr) },
        { id: 'arpu', value: r.arpu === null ? '–' : money(r.arpu) },
        { id: 'churn', value: pct(r.churn) },
        { id: 'ltv', value: r.ltv === null ? '–' : money(r.ltv) },
      ] as const)
    : []
  const c = data.concentration
  const maxMonths = Math.max(1, ...data.cohorts.map((row) => row.months.length))
  const hasCohorts = data.cohorts.some((row) => row.customers > 0)

  const intro = product
    ? t('introOne', { product: product.name })
    : group
      ? t('introGroup', { group })
      : t('intro')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">
            {intro} {t('currency', { currency: data.currency })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={moneyHref(path, state, {})}>{t('back')}</Link>
          </Button>
          <PeriodNav
            choice={state.period}
            href={(period) => moneyHref(`${path}/depth`, state, { period })}
            timeZone={data.timeZone}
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

      {r && (
        <section aria-labelledby="money-depth-retention" className="flex flex-col gap-3">
          <h2 id="money-depth-retention" className="text-base font-semibold">
            {t('retention.title')}{' '}
            <span className="font-normal text-muted-foreground">{words.in}</span>
          </h2>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
            {tiles.map((tile) => (
              <div
                key={tile.id}
                className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4"
              >
                <span className="flex items-center gap-1 text-sm text-muted-foreground">
                  {t(`retention.${tile.id}`)}
                  <InfoTip
                    label={t('infoLabel', { what: t(`retention.${tile.id}`) })}
                    title={t(`retention.${tile.id}`)}
                  >
                    {t(`retention.${tile.id}Info`)}
                  </InfoTip>
                </span>
                <span className="font-display text-2xl font-semibold tabular-nums">
                  {tile.value}
                </span>
              </div>
            ))}
          </div>
          {r.nrr === null && (
            <p className="text-sm text-muted-foreground">{t('retention.empty')}</p>
          )}
          {r.nrr !== null && r.ltv === null && (
            <p className="text-sm text-muted-foreground">{t('retention.noChurn')}</p>
          )}
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-1">
              <h2 className="text-base font-semibold">{t('methods.title')}</h2>
              <InfoTip
                label={t('infoLabel', { what: t('methods.title') })}
                title={t('methods.title')}
              >
                {t('methods.info')}
              </InfoTip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data.methods.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('methods.empty')}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('methods.method')}</TableHead>
                      <TableHead className="text-right">{t('methods.charges')}</TableHead>
                      <TableHead className="text-right">{t('methods.paid')}</TableHead>
                      <TableHead className="text-right">{t('methods.fees')}</TableHead>
                      <TableHead className="text-right">{t('methods.share')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.methods.map((m) => (
                      <TableRow key={m.method}>
                        <TableCell>
                          {methodName(m.method)}
                          {m.noFee > 0 && (
                            <span className="block text-xs text-muted-foreground">
                              {t('methods.noFee', { count: m.noFee })}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{count(m.count)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(m.paid)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(m.fee)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {pct(m.feeShare, 2)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-1">
              <h2 className="text-base font-semibold">{t('concentration.title')}</h2>
              <InfoTip
                label={t('infoLabel', { what: t('concentration.title') })}
                title={t('concentration.title')}
              >
                {t('concentration.info')}
              </InfoTip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {c.customers === 0 ? (
              <p className="text-sm text-muted-foreground">{t('concentration.empty')}</p>
            ) : (
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm">
                <dt className="text-muted-foreground">{t('concentration.customers')}</dt>
                <dd className="text-right tabular-nums">{count(c.customers)}</dd>
                <dt className="text-muted-foreground">{t('concentration.total')}</dt>
                <dd className="text-right tabular-nums">{money(c.total)}</dd>
                <dt>{t('concentration.top1')}</dt>
                <dd className="text-right font-medium tabular-nums">{pct(c.top1)}</dd>
                <dt>{t('concentration.top10')}</dt>
                <dd className="text-right font-medium tabular-nums">{pct(c.top10)}</dd>
                <dt>{t('concentration.half')}</dt>
                <dd className="text-right font-medium tabular-nums">
                  {t('concentration.halfValue', {
                    count: c.half,
                    n: count(c.half),
                    share: pct((c.half / c.customers) * 100, 0),
                  })}
                </dd>
              </dl>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            <h2 className="text-base font-semibold">{t('cohorts.title')}</h2>
            <InfoTip
              label={t('infoLabel', { what: t('cohorts.title') })}
              title={t('cohorts.title')}
            >
              {t('cohorts.info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!hasCohorts ? (
            <p className="text-sm text-muted-foreground">{t('cohorts.empty')}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <caption className="sr-only">{t('cohorts.caption')}</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('cohorts.cohort')}</TableHead>
                    <TableHead className="text-right">{t('cohorts.customers')}</TableHead>
                    <TableHead className="text-right">{t('cohorts.first')}</TableHead>
                    {Array.from({ length: maxMonths - 1 }, (_, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the month after the first is the key
                      <TableHead key={i} className="text-right">
                        {t('cohorts.month', { n: i + 1 })}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.cohorts
                    .filter((row) => row.customers > 0 || row.months.some((m) => m.amount !== 0))
                    .map((row) => (
                      <TableRow key={row.cohort}>
                        <TableHead scope="row" className="font-normal">
                          {monthName(row.cohort)}
                        </TableHead>
                        <TableCell className="text-right tabular-nums">
                          {count(row.customers)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {money(row.months[0]?.amount ?? 0)}
                        </TableCell>
                        {Array.from({ length: maxMonths - 1 }, (_, i) => {
                          const cell = row.months[i + 1]
                          return (
                            <TableCell
                              // biome-ignore lint/suspicious/noArrayIndexKey: the month after the first is the key
                              key={i}
                              className="text-right tabular-nums"
                              title={cell ? money(cell.amount) : undefined}
                            >
                              {cell ? (
                                <>
                                  {pct(cell.share, 0)}
                                  <span className="sr-only"> ({money(cell.amount)})</span>
                                </>
                              ) : (
                                ''
                              )}
                            </TableCell>
                          )
                        })}
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
