import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { ResultData } from '@/server/result'

/**
 * Break-even, burn and runway: the pace of the last closed months (revenue,
 * what goes out, result), the revenue a month where the result is zero, and,
 * for every product, how long the cash typed in lasts at that pace.
 */
export async function ResultPace({
  data,
  money,
  locale,
  showCash,
  cashHref,
}: {
  data: ResultData
  money: (minor: number) => string
  locale: string
  /** Every product: cash is the organization's. */
  showCash: boolean
  /** Where "Type in cash" goes; null when this person cannot change it. */
  cashHref: string | null
}) {
  const t = await getTranslations('result.pace')
  const { pace, cash } = data
  const monthName = (m: string, style: 'short' | 'long' = 'short') =>
    new Intl.DateTimeFormat(locale, { month: style, year: 'numeric', timeZone: 'UTC' }).format(
      new Date(`${m}-15T12:00:00Z`),
    )
  const day = (d: string) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
      new Date(`${d}T12:00:00Z`),
    )
  const months = (n: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n)
  const pct = (value: number) =>
    `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)}%`
  const span =
    pace && pace.months.length > 0
      ? pace.months.length === 1
        ? monthName(pace.months[0] as string)
        : t('span', {
            from: monthName(pace.months[0] as string),
            to: monthName(pace.months.at(-1) as string),
          })
      : ''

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
        {!pace ? (
          <p className="text-sm text-muted-foreground">{t('noMonth')}</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-3">
            <div className="flex flex-col gap-1">
              <span className="text-sm text-muted-foreground">{t('breakEven')}</span>
              <span className="font-display text-2xl font-semibold tabular-nums">
                {pace.breakEven === null ? '–' : t('perMonth', { amount: money(pace.breakEven) })}
              </span>
              <span className="text-xs text-muted-foreground">
                {pace.breakEven === null
                  ? t('noBreakEven')
                  : pace.gap && pace.gap > 0
                    ? t('gap', {
                        gap: money(pace.gap),
                        share: pct(pace.gross > 0 ? (pace.gap / pace.gross) * 100 : 100),
                        gross: money(pace.gross),
                      })
                    : t('past', { gross: money(pace.gross) })}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-sm text-muted-foreground">
                {pace.burn !== null ? t('burn') : t('surplus')}
              </span>
              <span
                className={cn(
                  'font-display text-2xl font-semibold tabular-nums',
                  pace.burn !== null ? 'text-error' : 'text-ok',
                )}
              >
                {pace.burn !== null
                  ? t('perMonth', { amount: money(pace.burn) })
                  : t('perMonth', { amount: money(pace.result) })}
              </span>
              <span className="text-xs text-muted-foreground">
                {pace.burn !== null ? t('burning', { span }) : t('notBurning', { span })}
              </span>
            </div>
            {showCash && (
              <div className="flex flex-col gap-1">
                <span className="text-sm text-muted-foreground">{t('runway')}</span>
                {cash ? (
                  <>
                    <span className="font-display text-2xl font-semibold tabular-nums">
                      {cash.runway
                        ? t('months', { n: months(cash.runway.months) })
                        : pace.burn === null
                          ? t('lasts')
                          : '–'}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {cash.amount === null
                        ? t('noRate', { currency: cash.typed.currency })
                        : cash.runway
                          ? t('until', {
                              cash: money(cash.amount),
                              day: day(cash.onDay),
                              month: monthName(cash.runway.until, 'long'),
                            })
                          : t('cashOn', { cash: money(cash.amount), day: day(cash.onDay) })}
                    </span>
                  </>
                ) : (
                  <span className="text-sm text-muted-foreground">{t('noCash')}</span>
                )}
                {cashHref && (
                  <Button asChild variant="outline" size="sm" className="mt-1 self-start">
                    <Link href={cashHref} scroll={false}>
                      {cash ? t('changeCash') : t('typeCash')}
                    </Link>
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
