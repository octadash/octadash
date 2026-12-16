import { type DatabaseUsage, databaseUsage, type SlowQuery, slowQueries } from '@octadash/db'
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

/** Connections this close to the server's limit read as a warning. */
const WARN_CONNECTIONS = 0.8

/**
 * Uptime's "Databases": each Postgres database a collector reads (size, how
 * much it grew in a day, connections against the server's limit) and the
 * queries that took the most time in the last 24 hours. Nothing shows until a
 * collector sends them; the Servers line says where the setup is.
 */
export async function InfraDatabases({
  orgId,
  projectIds,
}: {
  orgId: string
  /** null: every product. */
  projectIds: string[] | null
}) {
  const { clickhouse } = services()
  const [t, locale, databases, slow] = await Promise.all([
    getTranslations('infra.databases'),
    getLocale(),
    databaseUsage(clickhouse, orgId, projectIds).catch((): DatabaseUsage[] => []),
    slowQueries(clickhouse, orgId, projectIds, { hours: 24, limit: 5 }).catch(
      (): SlowQuery[] => [],
    ),
  ])
  if (databases.length === 0 && slow.length === 0) return null
  const servers = new Set(databases.map((d) => d.server)).size > 1
  const number = (value: number, digits = 0) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)
  const ms = (value: number) =>
    value >= 1000
      ? t('seconds', { value: number(value / 1000, 1) })
      : t('ms', { value: number(value, 1) })
  return (
    <section className="flex flex-col gap-3" aria-labelledby="databases-title">
      <h2
        id="databases-title"
        className="flex items-center gap-1 font-display text-lg font-semibold"
      >
        {t('title')}
        <InfoTip label={t('infoLabel')} title={t('title')}>
          {t('info')}
        </InfoTip>
      </h2>
      {databases.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                {servers && <TableHead>{t('columns.server')}</TableHead>}
                <TableHead>{t('columns.database')}</TableHead>
                <TableHead className="text-right">{t('columns.size')}</TableHead>
                <TableHead className="text-right">{t('columns.connections')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {databases.map((d) => {
                const share =
                  d.connections !== null && d.maxConnections
                    ? d.connections / d.maxConnections
                    : null
                return (
                  <TableRow key={`${d.server}\n${d.database}`}>
                    {servers && <TableCell className="text-sm">{d.server}</TableCell>}
                    <TableCell className="font-medium">{d.database}</TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {d.sizeBytes !== null ? readableBytes(d.sizeBytes, locale) : '–'}
                      {d.growthBytesDay !== null && d.growthBytesDay !== 0 && (
                        <span className="block text-xs text-muted-foreground">
                          {t(d.growthBytesDay > 0 ? 'grew' : 'shrank', {
                            value: readableBytes(Math.abs(d.growthBytesDay), locale),
                          })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      <span
                        className={
                          share !== null && share >= WARN_CONNECTIONS
                            ? 'font-medium text-warn'
                            : undefined
                        }
                      >
                        {d.connections !== null ? number(d.connections) : '–'}
                      </span>
                      {d.maxConnections !== null && (
                        <span className="block text-xs text-muted-foreground">
                          {t('ofMax', { max: number(d.maxConnections) })}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {slow.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('slowTitle')}</h3>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.query')}</TableHead>
                  <TableHead className="text-right">{t('columns.total')}</TableHead>
                  <TableHead className="text-right">{t('columns.calls')}</TableHead>
                  <TableHead className="text-right">{t('columns.mean')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {slow.map((q) => (
                  <TableRow key={`${q.server}\n${q.database}\n${q.query}`}>
                    <TableCell className="max-w-xl">
                      <code className="line-clamp-2 text-xs break-all" title={q.query}>
                        {q.query}
                      </code>
                      <span className="block text-xs text-muted-foreground">{q.database}</span>
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {ms(q.totalMs)}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {number(q.calls)}
                    </TableCell>
                    <TableCell className="text-right text-sm tabular-nums">
                      {ms(q.meanMs)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('noSlow')}</p>
      )}
    </section>
  )
}
