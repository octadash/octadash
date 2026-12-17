import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatMoney, type MoneyState } from '@/lib/money'
import { type BreakdownRow, CHANNEL_NAMES, KNOWN_CANCEL_REASONS } from '@/lib/money-breakdown'
import { cn } from '@/lib/utils'
import {
  BREAKDOWN_DIMENSIONS,
  loadMoneyBreakdown,
  type MoneyBreakdownData,
} from '@/server/money-breakdown'

const KNOWN = new Set<string>(KNOWN_CANCEL_REASONS)

/**
 * Where the revenue comes from, by plan, country and channel (revenue in the
 * period, customers, MRR at its end), and why subscriptions ended. Loads on
 * its own so the rest of Money shows first.
 */
export async function MoneyBreakdownCards({
  orgId,
  projectIds,
  state,
  locale,
  loading,
}: {
  orgId: string
  projectIds: string[] | null
  state: MoneyState
  locale: string
  /** Already started by the Money page, next to its own reads. */
  loading?: Promise<MoneyBreakdownData>
}) {
  const [data, t] = await Promise.all([
    loading ?? loadMoneyBreakdown(orgId, projectIds, state),
    getTranslations('moneyArea.breakdown'),
  ])
  const money = (minor: number) => formatMoney(minor, data.currency, locale)
  const number = (n: number) => new Intl.NumberFormat(locale).format(n)
  const pct = (value: number | null) =>
    value === null
      ? '–'
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`
  const regions = new Intl.DisplayNames([locale], { type: 'region' })
  const country = (code: string) => {
    try {
      return regions.of(code) ?? code
    } catch {
      return code
    }
  }
  const label = (dimension: (typeof BREAKDOWN_DIMENSIONS)[number], row: BreakdownRow) => {
    if (row.key === '*') return t('others')
    if (row.key === '') return t(`unknown.${dimension}`)
    if (dimension === 'plan') return data.planNames[`${row.connectionId}:${row.key}`] ?? row.key
    if (dimension === 'country') return country(row.key)
    if (row.key === 'promotional') return t('promotional')
    return CHANNEL_NAMES[row.key] ?? row.key
  }
  const reason = (code: string) =>
    KNOWN.has(code) ? t(`reasons.${code || 'none'}`) : code.replaceAll('_', ' ')
  const recurring =
    data.cancellations.total > 0 || data.plan.some((r) => r.mrr > 0 || r.subscriptions > 0)

  return (
    <section
      aria-label={t('label')}
      className={cn('grid gap-6', recurring && 'xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}
    >
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            <h2 id="money-breakdown" className="text-base font-semibold">
              {t('title')}
            </h2>
            <InfoTip label={t('infoLabel')} title={t('title')}>
              {t('info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="plan">
            <TabsList aria-labelledby="money-breakdown">
              {BREAKDOWN_DIMENSIONS.map((d) => (
                <TabsTrigger key={d} value={d}>
                  {t(`tabs.${d}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            {BREAKDOWN_DIMENSIONS.map((d) => (
              <TabsContent key={d} value={d}>
                {data[d].length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('empty')}</p>
                ) : (
                  <Table scrollLabel={t(`tabs.${d}`)}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t(`columns.${d}`)}</TableHead>
                        <TableHead className="text-right">{t('columns.revenue')}</TableHead>
                        <TableHead className="text-right">{t('columns.share')}</TableHead>
                        <TableHead className="text-right">{t('columns.customers')}</TableHead>
                        {recurring && (
                          <>
                            <TableHead className="text-right">{t('columns.mrr')}</TableHead>
                            <TableHead className="text-right">
                              {t('columns.subscriptions')}
                            </TableHead>
                          </>
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data[d].map((row) => (
                        <TableRow key={`${row.connectionId}:${row.key}`}>
                          <TableCell
                            className={cn(
                              'max-w-64 truncate',
                              (row.key === '' || row.key === '*') && 'text-muted-foreground',
                            )}
                          >
                            {label(d, row)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {money(row.revenue)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {pct(row.share)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number(row.customers)}
                          </TableCell>
                          {recurring && (
                            <>
                              <TableCell className="text-right tabular-nums">
                                {money(row.mrr)}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {number(row.subscriptions)}
                              </TableCell>
                            </>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </TabsContent>
            ))}
          </Tabs>
          {data.unconverted.length > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              {t('unconverted', { currencies: data.unconverted.join(', ') })}
            </p>
          )}
        </CardContent>
      </Card>

      {recurring && (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-1">
              <h2 className="text-base font-semibold">{t('cancellations.title')}</h2>
              <InfoTip label={t('cancellations.infoLabel')} title={t('cancellations.title')}>
                {t('cancellations.info')}
              </InfoTip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {data.cancellations.total === 0 ? (
              <p className="text-sm text-muted-foreground">{t('cancellations.empty')}</p>
            ) : (
              <>
                <p className="mb-3 text-sm">
                  {t('cancellations.summary', {
                    count: data.cancellations.total,
                    n: number(data.cancellations.total),
                    mrr: money(data.cancellations.mrr),
                  })}
                </p>
                <Table scrollLabel={t('cancellations.title')}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('cancellations.reason')}</TableHead>
                      <TableHead className="text-right">{t('columns.subscriptions')}</TableHead>
                      <TableHead className="text-right">{t('cancellations.lost')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.cancellations.rows.map((r) => (
                      <TableRow key={r.reason}>
                        <TableCell className={cn(r.reason === '' && 'text-muted-foreground')}>
                          {reason(r.reason)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {number(r.count)}
                          <span className="block text-xs text-muted-foreground">
                            {pct(r.share)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{money(r.mrr)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  )
}
