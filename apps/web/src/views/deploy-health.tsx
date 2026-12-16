import type { DeployHealthStats } from '@octadash/db'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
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
import { DEPLOY_HEALTH_DAYS, loadDeployHealth } from '@/server/deploys'

/** The period asked in the address, or 30 days. */
export function deployHealthDays(value: string | undefined) {
  const days = Number(value)
  return (DEPLOY_HEALTH_DAYS as readonly number[]).includes(days) ? days : 30
}

/**
 * How the products ship: deploys per week, failures and the time until a
 * deploy worked, rollbacks, and deploys followed by an emergency. Production
 * deploys of every source, per product and per repository or app.
 */
export async function DeployHealthView({
  orgId,
  projectIds,
  base,
  days,
  title,
  manager,
}: {
  orgId: string
  /** Products in view; null: every one. */
  projectIds: string[] | null
  /** `/all`, `/p/pagebird`, `/g/main`. */
  base: string
  days: number
  title?: string
  /** Owners and admins: the empty page links to where deploys are connected. */
  manager: boolean
}) {
  const [t, ts, locale, health] = await Promise.all([
    getTranslations('deployHealth'),
    getTranslations('emergency.deploys.source'),
    getLocale(),
    loadDeployHealth(orgId, projectIds, days),
  ])
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const share = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const when = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: health.timeZone,
  })
  const duration = (ms: number) => {
    const minutes = Math.max(1, Math.round(ms / 60_000))
    if (minutes < 60) return t('duration.minutes', { count: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 48 && minutes % 60 === 0) return t('duration.wholeHours', { count: hours })
    if (hours < 48) return t('duration.hours', { hours, minutes: minutes % 60 })
    return t('duration.days', { count: Math.round(hours / 24) })
  }
  const cells = (s: DeployHealthStats) => (
    <>
      <TableCell className="text-right tabular-nums">{s.deploys}</TableCell>
      <TableCell className="text-right tabular-nums">{number.format(s.perWeek)}</TableCell>
      <TableCell className="text-right tabular-nums">
        {s.failed === 0 ? (
          '0'
        ) : (
          <span className="text-error">
            {s.failed} ({share.format(s.failureRate ?? 0)})
          </span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span className="flex flex-col items-end gap-1">
          {s.recoveryMs === null ? '–' : duration(s.recoveryMs)}
          {s.unrecovered > 0 && (
            <Badge variant="warn">{t('unrecovered', { count: s.unrecovered })}</Badge>
          )}
        </span>
      </TableCell>
      <TableCell className="text-right tabular-nums">{s.rollbacks || '0'}</TableCell>
      <TableCell className="text-right tabular-nums">
        {s.followedByEmergency === 0 ? (
          '0'
        ) : (
          <span className="text-error">{s.followedByEmergency}</span>
        )}
      </TableCell>
      <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
        {s.lastAt ? when.format(s.lastAt) : '–'}
      </TableCell>
    </>
  )
  const emergencies = health.products.flatMap((p) =>
    p.emergencies.map((e) => ({ ...e, product: p.name, slug: p.slug })),
  )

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
          <nav aria-label={t('period')} className="flex items-center gap-1">
            {DEPLOY_HEALTH_DAYS.map((d) => (
              <Button key={d} variant={d === days ? 'secondary' : 'ghost'} size="sm" asChild>
                <Link
                  href={`${base}/uptime/deploys?days=${d}`}
                  aria-current={d === days ? 'page' : undefined}
                >
                  {t('days', { count: d })}
                </Link>
              </Button>
            ))}
          </nav>
          <Button variant="ghost" asChild>
            <Link href={`${base}/uptime`}>{t('back')}</Link>
          </Button>
        </div>
      </div>

      {health.products.length === 0 ? (
        <Empty className="rounded-xl border">
          <EmptyHeader>
            <EmptyTitle>{t('empty.title')}</EmptyTitle>
            <EmptyDescription>{t('empty.body')}</EmptyDescription>
          </EmptyHeader>
          {manager && (
            <EmptyContent>
              <Button variant="outline" asChild>
                <Link href="/settings/integrations#deploys-title">{t('empty.action')}</Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.name')}</TableHead>
                  <TableHead className="text-right">{t('columns.deploys')}</TableHead>
                  <TableHead className="text-right">{t('columns.perWeek')}</TableHead>
                  <TableHead className="text-right">{t('columns.failed')}</TableHead>
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-1">
                      {t('columns.recovery')}
                      <InfoTip label={t('recoveryInfoLabel')}>{t('recoveryInfo')}</InfoTip>
                    </span>
                  </TableHead>
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-1">
                      {t('columns.rollbacks')}
                      <InfoTip label={t('rollbackInfoLabel')}>{t('rollbackInfo')}</InfoTip>
                    </span>
                  </TableHead>
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-1">
                      {t('columns.emergency')}
                      <InfoTip label={t('emergencyInfoLabel')}>{t('emergencyInfo')}</InfoTip>
                    </span>
                  </TableHead>
                  <TableHead className="text-right">{t('columns.last')}</TableHead>
                </TableRow>
              </TableHeader>
              {health.products.map((p) => (
                <TableBody key={p.projectId} className="border-b last:border-b-0">
                  <TableRow className="bg-muted/40 font-medium">
                    <TableCell>{p.name}</TableCell>
                    {cells(p)}
                  </TableRow>
                  {p.targets.map((target) => (
                    <TableRow key={`${target.source}:${target.name}`}>
                      <TableCell className="pl-8">
                        <span className="flex items-center gap-2">
                          {target.name}
                          <Badge variant="outline">{ts(target.source)}</Badge>
                        </span>
                      </TableCell>
                      {cells(target)}
                    </TableRow>
                  ))}
                </TableBody>
              ))}
            </Table>
          </div>

          {emergencies.length > 0 && (
            <section aria-labelledby="deploy-emergencies" className="flex flex-col gap-2">
              <h2 id="deploy-emergencies" className="font-display text-lg font-semibold">
                {t('emergencies.title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('emergencies.body')}</p>
              <ul className="flex flex-col divide-y rounded-xl border">
                {emergencies
                  .sort((a, b) => b.at.getTime() - a.at.getTime())
                  .map((e) => (
                    <li
                      key={e.deployId}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                    >
                      <span className="text-sm">
                        {t('emergencies.item', {
                          product: e.product,
                          name: e.name,
                          at: when.format(e.at),
                          after: duration(e.afterMs),
                        })}
                      </span>
                      <Button variant="outline" size="sm" asChild>
                        <Link href={`/p/${e.slug}/emergencies/${e.incidentId}`}>
                          {t('emergencies.open')}
                        </Link>
                      </Button>
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('footnote', { zone: health.timeZone })}</p>
    </div>
  )
}
