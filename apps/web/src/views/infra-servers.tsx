import { diskTrends, hoursUntilFull, type ServerUsage, serverUsage } from '@octadash/db'
import { HardDriveIcon } from 'lucide-react'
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
import { readableBytes } from '@/lib/logs'
import { services } from '@/server/context'
import { listProjects } from '@/server/visible'

/** A disk this full, or full within this many days at its pace, reads as a warning. */
const WARN_PERCENT = 85
const WARN_DAYS = 7

/**
 * Uptime's "Servers": each server whose collector sends host metrics (the
 * OpenTelemetry Collector's host metrics receiver), with CPU, memory, each
 * disk with when it fills at its pace, and the network. A server belongs to
 * the product whose key its collector uses. A manager without any server gets
 * one line on how to send them, unless the page already has its own start
 * (`hint` false).
 */
export async function InfraServers({
  orgId,
  projectIds,
  manager,
  hint = true,
}: {
  orgId: string
  /** null: every product. */
  projectIds: string[] | null
  manager: boolean
  hint?: boolean
}) {
  const { db, clickhouse } = services()
  const [t, locale, products, servers, trends] = await Promise.all([
    getTranslations('infra.servers'),
    getLocale(),
    listProjects(db, orgId),
    serverUsage(clickhouse, orgId, projectIds).catch((): ServerUsage[] => []),
    diskTrends(clickhouse, new Date(), undefined, orgId).catch(() => []),
  ])
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/use/containers#${t('anchor')}`
  if (servers.length === 0) {
    if (!manager || !hint) return null
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <HardDriveIcon aria-hidden className="size-4 shrink-0" />
        {t('none')}
        <a href={docs} className="text-brand underline-offset-4 hover:underline">
          {t('how')}
        </a>
      </p>
    )
  }
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const many = new Set(servers.map((s) => s.projectId)).size > 1
  const left = new Map(
    trends.map((d) => [`${d.host}\n${d.mountpoint}`, hoursUntilFull(d)] as const),
  )
  const number = (value: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value)
  const rate = (bytes: number | null) =>
    bytes === null ? '–' : t('perSecond', { value: readableBytes(bytes, locale) })
  const sorted = [...servers].sort(
    (a, b) =>
      (nameOf.get(a.projectId) ?? '').localeCompare(nameOf.get(b.projectId) ?? '') ||
      a.host.localeCompare(b.host),
  )
  return (
    <section className="flex flex-col gap-3" aria-labelledby="servers-title">
      <h2 id="servers-title" className="flex items-center gap-1 font-display text-lg font-semibold">
        {t('title')}
        <InfoTip label={t('infoLabel')} title={t('title')}>
          {t('info')}
        </InfoTip>
      </h2>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              {many && <TableHead>{t('columns.product')}</TableHead>}
              <TableHead>{t('columns.server')}</TableHead>
              <TableHead className="text-right">{t('columns.cpu')}</TableHead>
              <TableHead className="text-right">{t('columns.memory')}</TableHead>
              <TableHead>{t('columns.disks')}</TableHead>
              <TableHead className="text-right">{t('columns.network')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((s) => (
              <TableRow key={s.host}>
                {many && <TableCell className="text-sm">{nameOf.get(s.projectId) ?? ''}</TableCell>}
                <TableCell className="font-medium">{s.host}</TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {s.cpu !== null ? `${number(s.cpu)}%` : '–'}
                  {s.load !== null && (
                    <span className="block text-xs text-muted-foreground">
                      {t('load', { value: number(s.load) })}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {s.memory !== null ? `${number(s.memory)}%` : '–'}
                  {s.memoryUsedBytes !== null && s.memoryTotalBytes !== null && (
                    <span className="block text-xs text-muted-foreground">
                      {t('ofTotal', {
                        used: readableBytes(s.memoryUsedBytes, locale),
                        total: readableBytes(s.memoryTotalBytes, locale),
                      })}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-sm">
                  {s.disks.length === 0 ? (
                    '–'
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {s.disks.map((d) => {
                        const hours = left.get(`${s.host}\n${d.mountpoint}`) ?? null
                        const days = hours === null ? null : hours / 24
                        const warn =
                          (d.percent !== null && d.percent >= WARN_PERCENT) ||
                          (days !== null && days <= WARN_DAYS)
                        return (
                          <li key={d.mountpoint} className="flex flex-col">
                            <span className="tabular-nums">
                              <code className="text-xs">{d.mountpoint}</code>{' '}
                              <span className={warn ? 'font-medium text-warn' : undefined}>
                                {d.percent !== null ? `${number(d.percent)}%` : '–'}
                              </span>
                              {d.sizeBytes !== null && (
                                <span className="text-muted-foreground">
                                  {' '}
                                  {t('ofSize', { size: readableBytes(d.sizeBytes, locale) })}
                                </span>
                              )}
                            </span>
                            {days !== null && days <= 90 && (
                              <span
                                className={
                                  warn
                                    ? 'text-xs font-medium text-warn'
                                    : 'text-xs text-muted-foreground'
                                }
                              >
                                {hours !== null && hours < 48
                                  ? t('fullInHours', { hours: Math.round(hours) })
                                  : t('fullInDays', { days: Math.round(days) })}
                              </span>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  <span className="block">{t('in', { value: rate(s.networkIn) })}</span>
                  <span className="block text-muted-foreground">
                    {t('out', { value: rate(s.networkOut) })}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
