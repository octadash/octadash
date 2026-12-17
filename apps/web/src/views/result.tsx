import { DEFAULT_BASIS, type ExpenseBasis } from '@octadash/db'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { CashForm } from '@/components/cash-form'
import { InfoTip } from '@/components/info-tip'
import { TaxRatesForm } from '@/components/tax-rates-form'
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
import { UrlDialog } from '@/components/url-dialog'
import { digitsOf, formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { services } from '@/server/context'
import { loadResult, type ResultTotals } from '@/server/result'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'
import { MonthNav } from './expenses'
import { ResultPace } from './result-pace'

export { parseBasis } from '@octadash/db'

/**
 * Result: what each product earned and spent. Gross revenue less gateway
 * fees and tax is net revenue; less every cost is the result. The month, the
 * year so far and since the first data, for every product, a group or one.
 */
export async function ResultView({
  orgId,
  projectIds,
  path,
  month,
  basis,
  dialog,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/result", "/g/<slug>/result", "/p/<slug>/result". */
  path: string
  month: string | null
  basis: ExpenseBasis
  dialog: string | null
  group?: string
  product?: { id: string; name: string; slug: string }
}) {
  const [{ org, access }, t, locale] = await Promise.all([
    requireOrg(),
    getTranslations('result'),
    getLocale(),
  ])
  const manager = canManage(org.role)
  const now = new Date()
  const data = await loadResult(orgId, projectIds, month ?? '9999-12', basis, now)
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`
  const monthLabel = (m: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(`${m}-15T12:00:00Z`),
    )
  const monthTitle = (m: string) => {
    const text = monthLabel(m)
    return text.charAt(0).toUpperCase() + text.slice(1)
  }
  const current = data.today.slice(0, 7)
  const query: Record<string, string> = basis === DEFAULT_BASIS ? {} : { basis }
  const withMonth = (extra: Record<string, string>) => {
    const params = new URLSearchParams({
      ...(data.month !== current ? { month: data.month } : {}),
      ...extra,
    })
    const q = params.toString()
    return q ? `${path}?${q}` : path
  }
  const expensesPath = path.replace(/\/result$/, '/costs/expenses')
  const intro = product
    ? t('introOne', { product: product.name })
    : group
      ? t('introGroup', { group })
      : t('intro')

  const tone = (value: number) => (value < 0 ? 'text-error' : value > 0 ? 'text-ok' : '')
  const tiles: { id: 'month' | 'year' | 'all'; totals: ResultTotals; label: string }[] = [
    { id: 'month', totals: data.totals.month, label: monthLabel(data.month) },
    { id: 'year', totals: data.totals.year, label: data.month.slice(0, 4) },
    { id: 'all', totals: data.totals.all, label: monthLabel(data.since) },
  ]
  const m = data.totals.month
  const steps: { id: string; value: number; strong?: boolean; minus?: boolean; note?: string }[] = [
    { id: 'gross', value: m.gross },
    { id: 'fees', value: m.fees, minus: true },
    {
      id: 'tax',
      value: m.tax,
      minus: true,
      note: m.estimatedMonths > 0 ? t('steps.taxEstimated') : undefined,
    },
    { id: 'net', value: m.net, strong: true },
    { id: 'costs', value: m.costs, minus: true },
    { id: 'result', value: m.result, strong: true },
  ]

  let taxDialog = null
  if (dialog === 'tax' && manager) {
    const projects = await listProjects(services().db, orgId)
    const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
    const rateOf = (id: string | null) => {
      const found = data.rates.find((r) => r.projectId === id)
      return found ? String(found.percent).replace('.', locale.startsWith('pt') ? ',' : '.') : ''
    }
    taxDialog = (
      <UrlDialog title={t('tax.title')} description={t('tax.intro')}>
        <TaxRatesForm
          organization={rateOf(null)}
          products={shown.map((p) => ({ id: p.id, name: p.name, percent: rateOf(p.id) }))}
        />
      </UrlDialog>
    )
  }

  // Cash is the organization's: typed in and shown only with every product.
  const wholeOrg = projectIds === null && access === null
  let cashDialog = null
  if (dialog === 'cash' && manager && wholeOrg) {
    const digits = digitsOf(data.currency)
    const typed = data.cash?.amount
    cashDialog = (
      <UrlDialog title={t('cash.title')} description={t('cash.intro')}>
        <CashForm
          currency={data.currency}
          amount={
            typed == null
              ? ''
              : new Intl.NumberFormat(locale, {
                  minimumFractionDigits: digits,
                  maximumFractionDigits: digits,
                  useGrouping: false,
                }).format(typed / 10 ** digits)
          }
          today={data.today}
        />
      </UrlDialog>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{intro}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MonthNav path={path} month={data.month} current={current} query={query} />
          <fieldset className="flex items-center rounded-lg border border-border p-0.5">
            <legend className="sr-only">{t('basis.label')}</legend>
            {(['use', 'paid'] as const).map((id) => (
              <Link
                key={id}
                href={withMonth(id === DEFAULT_BASIS ? {} : { basis: id })}
                aria-current={basis === id ? 'true' : undefined}
                className={cn(
                  'rounded-md px-2.5 py-1 text-sm',
                  basis === id
                    ? 'bg-brand/10 font-medium text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {t(`basis.${id}`)}
              </Link>
            ))}
          </fieldset>
          <InfoTip label={t('basis.infoLabel')} title={t('basis.label')}>
            {t('basis.info')}
          </InfoTip>
          <Button asChild variant="outline" size="sm">
            <Link href={expensesPath}>{t('expenses')}</Link>
          </Button>
          {manager && (
            <Button asChild variant="outline" size="sm">
              <Link href={withMonth({ ...query, dialog: 'tax' })} scroll={false}>
                {t('taxButton')}
              </Link>
            </Button>
          )}
        </div>
      </div>

      <ul className="grid gap-4 sm:grid-cols-3">
        {tiles.map((tile) => (
          <li key={tile.id}>
            <Card className="h-full">
              <CardContent className="flex flex-col gap-1">
                <span className="text-sm text-muted-foreground">
                  {t(`tiles.${tile.id}`, { month: tile.label })}
                </span>
                <span
                  className={cn(
                    'font-display text-2xl font-semibold tabular-nums',
                    tone(tile.totals.result),
                  )}
                >
                  {money(tile.totals.result)}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t('tiles.line', {
                    gross: money(tile.totals.gross),
                    costs: money(tile.totals.costs + tile.totals.fees + tile.totals.tax),
                  })}
                </span>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>

      <ResultPace
        data={data}
        money={money}
        locale={locale}
        showCash={wholeOrg}
        cashHref={manager && wholeOrg ? withMonth({ ...query, dialog: 'cash' }) : null}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="flex items-center gap-1 text-base font-semibold">
                {t('steps.title', { month: monthLabel(data.month) })}
                <InfoTip label={t('infoLabel')} title={t('steps.infoTitle')}>
                  {t('steps.info')}
                </InfoTip>
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="flex flex-col divide-y divide-border">
              {steps.map((s) => (
                <div
                  key={s.id}
                  className={cn(
                    'flex items-baseline justify-between gap-3 py-2',
                    s.strong && 'font-semibold',
                  )}
                >
                  <dt className="flex flex-col">
                    <span>{t(`steps.${s.id}`)}</span>
                    {s.note && (
                      <span className="text-xs font-normal text-muted-foreground">{s.note}</span>
                    )}
                  </dt>
                  <dd
                    className={cn(
                      'whitespace-nowrap tabular-nums',
                      s.id === 'result' && tone(s.value),
                    )}
                  >
                    {s.minus && s.value !== 0 ? `− ${money(s.value)}` : money(s.value)}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
              {t('margin', { margin: pct(m.margin) })}
            </p>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t('months.title')}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('months.month')}</TableHead>
                  <TableHead className="text-right">{t('months.gross')}</TableHead>
                  <TableHead className="text-right">{t('months.deductions')}</TableHead>
                  <TableHead className="text-right">{t('months.costs')}</TableHead>
                  <TableHead className="text-right">{t('months.result')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...data.series].reverse().map((row) => (
                  <TableRow key={row.month}>
                    <TableCell>{monthTitle(row.month)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(row.gross)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.deductions)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(row.costs)}</TableCell>
                    <TableCell
                      className={cn('text-right font-medium tabular-nums', tone(row.result))}
                    >
                      {money(row.result)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-2 text-xs text-muted-foreground">{t('months.note')}</p>
          </CardContent>
        </Card>
      </div>

      {!product && (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t('products.title')}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('products.product')}</TableHead>
                  <TableHead className="text-right">{t('products.gross')}</TableHead>
                  <TableHead className="text-right">{t('products.deductions')}</TableHead>
                  <TableHead className="text-right">{t('products.costs')}</TableHead>
                  <TableHead className="text-right">{t('products.month')}</TableHead>
                  <TableHead className="text-right">{t('products.year')}</TableHead>
                  <TableHead className="text-right">{t('products.all')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.project?.id ?? 'general'}>
                    <TableCell className="font-medium">
                      {row.project ? (
                        <Link
                          href={`/p/${row.project.slug}/result${data.month !== current ? `?month=${data.month}` : ''}`}
                          className="hover:underline"
                        >
                          {row.project.name}
                        </Link>
                      ) : (
                        <span className="flex flex-col">
                          <span>{t('products.general')}</span>
                          <span className="text-xs font-normal text-muted-foreground">
                            {t('products.generalHint')}
                          </span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.month.gross)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.month.fees + row.month.tax)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(row.month.costs)}
                    </TableCell>
                    <TableCell
                      className={cn('text-right font-medium tabular-nums', tone(row.month.result))}
                    >
                      {money(row.month.result)}
                    </TableCell>
                    <TableCell className={cn('text-right tabular-nums', tone(row.year.result))}>
                      {money(row.year.result)}
                    </TableCell>
                    <TableCell className={cn('text-right tabular-nums', tone(row.all.result))}>
                      {money(row.all.result)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {data.unconverted.length > 0 && (
        <p className="text-sm text-warn">
          {t('unconverted', { currencies: data.unconverted.join(', ') })}
        </p>
      )}
      {!data.complete && <p className="text-sm text-warn">{t('incomplete')}</p>}
      {taxDialog}
      {cashDialog}
    </div>
  )
}
