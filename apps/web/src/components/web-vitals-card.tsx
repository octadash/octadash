import {
  rateWebVital,
  WEB_VITAL_LIMITS,
  WEB_VITALS,
  type WebVital,
  type WebVitalRating,
  type WebVitals,
} from '@octadash/db'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { cn } from '@/lib/utils'
import { InfoTip } from './info-tip'
import { Card, CardContent, CardHeader } from './ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

/** The vitals the pages table shows; FCP and TTFB stay in the summary. */
const PAGE_VITALS = ['LCP', 'INP', 'CLS'] as const satisfies readonly WebVital[]

const TONE: Record<WebVitalRating, string> = {
  good: 'bg-ok',
  improve: 'bg-warn',
  poor: 'bg-destructive',
}

/**
 * Speed as visitors' browsers measured it: Google's Core Web Vitals at the
 * 75th percentile of page views, each with its rating in words (never color
 * alone) and the share of views that were good, needed improvement or were
 * poor, then the busiest pages. A page links to the whole Traffic page
 * filtered to it.
 */
export async function WebVitalsCard({
  vitals,
  products,
  several,
  pageHref,
}: {
  vitals: WebVitals
  /** Product id to name, for pages of several products. */
  products: Record<string, string>
  several: boolean
  /** The Traffic page filtered to a page. */
  pageHref: (path: string) => string
}) {
  const [t, locale] = await Promise.all([getTranslations('traffic.vitals'), getLocale()])
  const seconds = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const ms = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 })
  const cls = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 })
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  const number = new Intl.NumberFormat(locale)
  const show = (vital: WebVital, value: number) =>
    vital === 'CLS'
      ? cls.format(value)
      : value >= 1000
        ? t('seconds', { value: seconds.format(value / 1000) })
        : t('ms', { value: ms.format(value) })
  const limits = (vital: WebVital) => {
    const [good, poor] = WEB_VITAL_LIMITS[vital]
    return t('limits', { good: show(vital, good), poor: show(vital, poor) })
  }
  const rated = (vital: WebVital, value: number | null) => {
    if (value === null) return <span className="text-muted-foreground">—</span>
    const rating = rateWebVital(vital, value)
    return (
      <span className="flex items-center gap-1.5 tabular-nums">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TONE[rating])} />
        {show(vital, value)}
        <span className="sr-only">, {t(`rating.${rating}`)}</span>
      </span>
    )
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-1">
        <h2 className="flex items-center gap-1 text-base font-semibold">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h2>
        <p className="text-sm text-muted-foreground">
          {vitals.views > 0 ? t('intro', { count: vitals.views }) : t('empty')}
        </p>
      </CardHeader>
      {vitals.views > 0 && (
        <CardContent className="flex flex-col gap-6">
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {WEB_VITALS.map((vital) => {
              const v = vitals.vitals[vital]
              const rating = v.p75 === null ? null : rateWebVital(vital, v.p75)
              const parts = (['good', 'improve', 'poor'] as const).map((r) => ({
                r,
                share: v.samples > 0 ? v[r] / v.samples : 0,
              }))
              return (
                <li
                  key={vital}
                  className="flex flex-col gap-1 rounded-xl border border-border bg-card p-3"
                >
                  <span className="flex items-center gap-1 text-sm text-muted-foreground">
                    {t(`names.${vital}`)}
                    <InfoTip label={t('vitalInfoLabel', { name: vital })} title={vital}>
                      {t(`about.${vital}`)} {limits(vital)}
                    </InfoTip>
                  </span>
                  <span className="text-xs text-muted-foreground">{vital}</span>
                  <span className="font-display text-2xl font-semibold tabular-nums">
                    {v.p75 === null ? '—' : show(vital, v.p75)}
                  </span>
                  <span className="flex items-center gap-1.5 text-sm">
                    {rating ? (
                      <>
                        <span aria-hidden className={cn('size-2 rounded-full', TONE[rating])} />
                        {t(`rating.${rating}`)}
                      </>
                    ) : (
                      <span className="text-muted-foreground">{t('notMeasured')}</span>
                    )}
                  </span>
                  {v.samples > 0 && (
                    <>
                      <div aria-hidden className="mt-1 flex h-1.5 overflow-hidden rounded-full">
                        {parts.map((p) => (
                          <span
                            key={p.r}
                            className={TONE[p.r]}
                            style={{ width: `${p.share * 100}%` }}
                          />
                        ))}
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {t('shares', {
                          good: percent.format(parts[0]?.share ?? 0),
                          poor: percent.format(parts[2]?.share ?? 0),
                          count: v.samples,
                        })}
                      </span>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
          {vitals.pages.length > 0 && (
            <Table>
              <caption className="sr-only">{t('pagesCaption')}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('page')}</TableHead>
                  <TableHead className="text-right">{t('views')}</TableHead>
                  {PAGE_VITALS.map((vital) => (
                    <TableHead key={vital}>{vital}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {vitals.pages.map((page) => (
                  <TableRow key={`${page.product}:${page.path}`}>
                    <TableCell className="max-w-72 truncate">
                      <Link
                        href={pageHref(page.path)}
                        className="underline-offset-4 hover:underline"
                        title={t('filterPage', { page: page.path || '/' })}
                      >
                        {several && (
                          <span className="text-muted-foreground">
                            {products[page.product] ?? ''} ·{' '}
                          </span>
                        )}
                        {page.path || '/'}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(page.views)}
                    </TableCell>
                    {PAGE_VITALS.map((vital) => (
                      <TableCell key={vital}>{rated(vital, page.p75[vital])}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      )}
    </Card>
  )
}
