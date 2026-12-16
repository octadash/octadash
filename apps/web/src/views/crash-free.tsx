import { crashFreeRate, crashFreeSessions } from '@octadash/db'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { services } from '@/server/context'

/** Under this share of crash-free sessions a version reads as a warning. */
const WARN_BELOW = 0.99

/**
 * Errors' "Crash-free sessions": for products with an app (the React Native
 * SDK), the share of sessions of the period that did not end in a crash, and
 * by app version, so a release that crashes more stands out. Nothing without
 * app sessions in the period.
 */
export async function CrashFreeSessions({
  orgId,
  projectIds,
  from,
  to,
}: {
  orgId: string
  projectIds: string[]
  from: Date
  to: Date
}) {
  const { clickhouse } = services()
  const [data, t, locale] = await Promise.all([
    crashFreeSessions(clickhouse, { orgId, projectIds, from, to }).catch(() => null),
    getTranslations('errorsArea.crashFree'),
    getLocale(),
  ])
  const rate = data ? crashFreeRate(data) : null
  if (!data || rate === null) return null
  const number = new Intl.NumberFormat(locale)
  const percent = (value: number) =>
    new Intl.NumberFormat(locale, {
      style: 'percent',
      minimumFractionDigits: 1,
      maximumFractionDigits: value < 0.999 && value > 0.99 ? 2 : 1,
    }).format(value)
  return (
    <section aria-labelledby="crash-free-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id="crash-free-title"
          className="flex items-center gap-1 font-display text-lg font-semibold"
        >
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h2>
        <span
          className={cn(
            'font-display text-2xl font-semibold tabular-nums',
            rate < WARN_BELOW && 'text-warn',
          )}
        >
          {percent(rate)}
        </span>
        <span className="text-sm text-muted-foreground">
          {t('summary', {
            crashed: number.format(data.crashed),
            sessions: number.format(data.sessions),
          })}
        </span>
      </div>
      {data.versions.length > 1 && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('version')}</TableHead>
                <TableHead className="text-right">{t('sessions')}</TableHead>
                <TableHead className="text-right">{t('crashed')}</TableHead>
                <TableHead className="text-right">{t('rate')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.versions.map((v) => {
                const r = crashFreeRate(v) ?? 1
                return (
                  <TableRow key={v.version}>
                    <TableCell className="font-mono text-sm">
                      {v.version || <span className="font-sans">{t('noVersion')}</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.sessions)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(v.crashed)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right tabular-nums',
                        r < WARN_BELOW && 'font-medium text-warn',
                      )}
                    >
                      {percent(r)}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
