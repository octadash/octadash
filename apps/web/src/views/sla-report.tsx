import type { Level } from '@octadash/uptime/sla'
import { shiftMonth } from '@octadash/uptime/sla'
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { SloDialog } from '@/components/slo-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { budgetLeftMs, slaReport } from '@/server/sla'

/** Truncated, never rounded up: 99.996% must not read as 100%. */
function percent(value: number | null, locale: string) {
  if (value === null) return '–'
  const digits = value === 100 || value === 0 ? 0 : value >= 99 ? 3 : 2
  const factor = 10 ** digits
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.floor(value * factor) / factor)}%`
}

/** A target as it was set: 99.95%, never 99.950%. */
function targetText(value: number, locale: string) {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(value)}%`
}

/**
 * Service levels of a calendar month: availability over time (not checks)
 * per product and monitor, against the targets set, with the downtime the
 * target still allows. Months in the organization's time zone.
 */
export async function SlaReportView({
  orgId,
  projectIds,
  base,
  month,
  title,
  manager,
}: {
  orgId: string
  /** Products in view; null: every one. */
  projectIds: string[] | null
  /** `/all`, `/p/pagebird`, `/g/main`. */
  base: string
  month: string | undefined
  title?: string
  manager: boolean
}) {
  const [t, locale, report] = await Promise.all([
    getTranslations('sla'),
    getLocale(),
    slaReport(orgId, projectIds, month),
  ])
  const monthLong = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${report.month}-15T00:00:00Z`))
  const monthName = monthLong.charAt(0).toLocaleUpperCase(locale) + monthLong.slice(1)
  const duration = (ms: number) => {
    const seconds = Math.round(Math.abs(ms) / 1000)
    if (seconds < 60) return t('duration.seconds', { count: seconds })
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return t('duration.minutes', { count: minutes })
    return t('duration.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
  }
  const budget = (target: number | null, level: Level) => {
    const left = budgetLeftMs(target, level)
    if (left === null) return '–'
    return left >= 0 ? t('left', { time: duration(left) }) : t('over', { time: duration(left) })
  }
  const verdict = (met: boolean | null) =>
    met === null ? null : met ? (
      <Badge variant="ok">{t('met')}</Badge>
    ) : (
      <Badge variant="error">{t('missed')}</Badge>
    )
  const scope =
    projectIds === null ? '' : `&product=${report.products.map((p) => p.slug).join(',')}`
  const csv = `/api/v1/export/sla?month=${report.month}${scope}`
  const previous = shiftMonth(report.month, -1)
  const next = report.partial ? null : shiftMonth(report.month, 1)
  const monitors = report.products.reduce((n, p) => n + p.monitors.length, 0)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <h1 className="font-display text-3xl font-semibold">
            {title ? `${t('title')} · ${title}` : t('title')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('intro')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <nav aria-label={t('months')} className="flex items-center gap-1">
            <Button variant="outline" size="icon" asChild>
              <Link href={`${base}/uptime/sla?month=${previous}`} aria-label={t('previous')}>
                <ChevronLeftIcon aria-hidden />
              </Link>
            </Button>
            <p className="min-w-40 px-2 text-center text-sm font-medium" aria-live="polite">
              {report.partial ? t('soFar', { month: monthName }) : monthName}
            </p>
            {next ? (
              <Button variant="outline" size="icon" asChild>
                <Link href={`${base}/uptime/sla?month=${next}`} aria-label={t('next')}>
                  <ChevronRightIcon aria-hidden />
                </Link>
              </Button>
            ) : (
              <Button variant="outline" size="icon" disabled aria-label={t('next')}>
                <ChevronRightIcon aria-hidden />
              </Button>
            )}
          </nav>
          {monitors > 0 && (
            <Button variant="outline" asChild>
              <a href={csv} download>
                <DownloadIcon data-icon="inline-start" aria-hidden />
                {t('csv')}
              </a>
            </Button>
          )}
          <Button variant="ghost" asChild>
            <Link href={`${base}/uptime`}>{t('back')}</Link>
          </Button>
        </div>
      </div>

      {monitors === 0 ? (
        <Empty className="rounded-xl border">
          <EmptyHeader>
            <EmptyTitle>{t('empty.title')}</EmptyTitle>
            <EmptyDescription>{t('empty.body')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.name')}</TableHead>
                <TableHead className="text-right">{t('columns.availability')}</TableHead>
                <TableHead className="text-right">
                  <span className="inline-flex items-center gap-1">
                    {t('columns.target')}
                    <InfoTip label={t('targetInfoLabel')}>{t('targetInfo')}</InfoTip>
                  </span>
                </TableHead>
                <TableHead className="text-right">{t('columns.downtime')}</TableHead>
                <TableHead className="text-right">{t('columns.outages')}</TableHead>
                <TableHead className="text-right">{t('columns.longest')}</TableHead>
                <TableHead className="text-right">{t('columns.budget')}</TableHead>
                {manager && (
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            {report.products
              .filter((p) => p.monitors.length > 0)
              .map((p) => (
                <TableBody key={p.id} className="border-b last:border-b-0">
                  <TableRow className="bg-muted/40 font-medium">
                    <TableCell>
                      <span className="flex items-center gap-2">
                        {p.name}
                        {verdict(p.met)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {percent(p.level.availability, locale)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {p.target === null ? '–' : targetText(p.target, locale)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {p.level.downMs > 0 ? duration(p.level.downMs) : '–'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.level.outages}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {p.level.longestMs > 0 ? duration(p.level.longestMs) : '–'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {budget(p.target, p.level)}
                    </TableCell>
                    {manager && (
                      <TableCell className="text-right">
                        <SloDialog slug={p.slug} name={p.name} current={p.target} />
                      </TableCell>
                    )}
                  </TableRow>
                  {p.monitors.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="pl-8">
                        <span className="flex items-center gap-2">
                          {m.name}
                          {m.paused && <Badge variant="outline">{t('paused')}</Badge>}
                          {verdict(m.met)}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {percent(m.level.availability, locale)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {m.target === null ? (
                          '–'
                        ) : m.ownTarget === null ? (
                          <span title={t('fromProduct')} className="text-muted-foreground">
                            {targetText(m.target, locale)}
                          </span>
                        ) : (
                          targetText(m.target, locale)
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {m.level.downMs > 0 ? duration(m.level.downMs) : '–'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{m.level.outages}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {m.level.longestMs > 0 ? duration(m.level.longestMs) : '–'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {budget(m.target, m.level)}
                      </TableCell>
                      {manager && (
                        <TableCell className="text-right">
                          <SloDialog
                            slug={p.slug}
                            monitor={m.id}
                            name={m.name}
                            current={m.ownTarget}
                            inherited={p.target}
                          />
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              ))}
          </Table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t('footnote', { zone: report.timeZone })}</p>
    </div>
  )
}
