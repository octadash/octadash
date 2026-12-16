import { containerUsage, listConnections, listProductInfra, usageOf } from '@octadash/db'
import { infraPlatform } from '@octadash/integrations'
import { ExternalLinkIcon, ServerIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { StatusDot } from '@/components/status-dot'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { infraLook, infraWord } from '@/lib/infra'
import { readableBytes } from '@/lib/logs'
import { services } from '@/server/context'
import { listProjects } from '@/server/visible'

/**
 * Uptime's "Containers": what the products run on a hosting platform
 * (Coolify), with the state, restarts of the last day and the last deploy of
 * each. Problems first. Nothing shows until a resource has a product; a
 * manager without any platform connected gets one line on where to start,
 * unless the page already has its own start (`hint` false).
 */
export async function InfraContainers({
  orgId,
  projectIds,
  manager,
  hint = true,
}: {
  orgId: string
  /** null: every product. */
  projectIds: string[] | null
  manager: boolean
  /** false: nothing at all when no item has a product yet (the page already says where to start). */
  hint?: boolean
}) {
  const { db, clickhouse } = services()
  const [t, format, locale, products, connections, usage] = await Promise.all([
    getTranslations('infra'),
    getFormatter(),
    getLocale(),
    listProjects(db, orgId),
    listConnections(db, orgId),
    // CPU and memory are extra: without ClickHouse the table still shows the rest.
    containerUsage(clickhouse, orgId).catch(() => new Map()),
  ])
  const ids = projectIds ?? products.map((p) => p.id)
  const rows = await listProductInfra(db, orgId, ids)
  const platforms = connections.filter((c) => infraPlatform(c.integration))
  if (rows.length === 0) {
    if (!manager || !hint) return null
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <ServerIcon aria-hidden className="size-4 shrink-0" />
        {platforms.length === 0 ? t('boardNone') : t('boardNoProduct')}
        <Link
          href={
            platforms.length === 1
              ? `/settings/integrations/${platforms[0]?.id}`
              : '/settings/integrations'
          }
          className="text-brand underline-offset-4 hover:underline"
        >
          {platforms.length === 0 ? t('connect.button') : t('boardLink')}
        </Link>
      </p>
    )
  }
  const nameOf = new Map(products.map((p) => [p.id, p.name]))
  const many = new Set(rows.map((r) => r.projectId)).size > 1
  const order = { down: 0, unknown: 1, up: 2, none: 3 }
  const sorted = [...rows].sort(
    (a, b) =>
      order[infraLook(a)] - order[infraLook(b)] ||
      Number(b.lastDeploy?.status === 'failed') - Number(a.lastDeploy?.status === 'failed') ||
      b.restartsDay - a.restartsDay ||
      (nameOf.get(a.projectId ?? '') ?? '').localeCompare(nameOf.get(b.projectId ?? '') ?? '') ||
      a.name.localeCompare(b.name),
  )
  const now = new Date()
  const usageBy = new Map(sorted.map((r) => [`${r.connectionId}-${r.id}`, usageOf(usage, r.id)]))
  const withUsage = [...usageBy.values()].some(Boolean)
  const percent = (value: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value)
  const docs = `https://docs.octadash.com${locale.startsWith('pt') ? '/pt' : ''}/use/containers#${t('usage.anchor')}`
  return (
    <section className="flex flex-col gap-3" aria-labelledby="containers-title">
      <h2
        id="containers-title"
        className="flex items-center gap-1 font-display text-lg font-semibold"
      >
        {t('boardTitle')}
        <InfoTip label={t('infoLabel')} title={t('boardTitle')}>
          {t('boardInfo')}
        </InfoTip>
      </h2>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              {many && <TableHead>{t('columns.productName')}</TableHead>}
              <TableHead>{t('columns.name')}</TableHead>
              <TableHead>{t('columns.state')}</TableHead>
              <TableHead className="text-right">{t('columns.restartsDay')}</TableHead>
              {withUsage && <TableHead className="text-right">{t('columns.cpu')}</TableHead>}
              {withUsage && <TableHead className="text-right">{t('columns.memory')}</TableHead>}
              <TableHead>{t('columns.deploy')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => {
              const d = r.lastDeploy
              const u = usageBy.get(`${r.connectionId}-${r.id}`) ?? null
              return (
                <TableRow key={`${r.connectionId}-${r.id}`}>
                  {many && (
                    <TableCell className="text-sm">{nameOf.get(r.projectId ?? '') ?? ''}</TableCell>
                  )}
                  <TableCell>
                    <span className="flex flex-col gap-0.5">
                      {r.link ? (
                        <a
                          href={r.link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
                        >
                          {r.name}
                          <ExternalLinkIcon
                            aria-hidden
                            className="size-3.5 text-muted-foreground"
                          />
                        </a>
                      ) : (
                        <span className="font-medium">{r.name}</span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {t(`kinds.${r.kind}`)} · {r.connectionName}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">
                    <span className="inline-flex items-center gap-1.5">
                      <StatusDot status={infraLook(r)} />
                      {t(`states.${infraWord(r)}`)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {t('since', { time: format.relativeTime(r.stateSince, now) })}
                    </span>
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">
                    <span className={r.restartsDay > 0 ? 'font-medium text-warn' : undefined}>
                      {r.restartsDay}
                    </span>
                    {r.gaveUp && <span className="block text-xs text-error">{t('gaveUp')}</span>}
                  </TableCell>
                  {withUsage && (
                    <TableCell className="text-right text-sm tabular-nums">
                      {u?.cpu != null ? `${percent(u.cpu)}%` : '–'}
                      {u && u.containers > 1 && (
                        <span className="block text-xs text-muted-foreground">
                          {t('usage.containers', { count: u.containers })}
                        </span>
                      )}
                    </TableCell>
                  )}
                  {withUsage && (
                    <TableCell className="text-right text-sm tabular-nums">
                      {u?.memoryBytes != null ? readableBytes(u.memoryBytes, locale) : '–'}
                      {u?.memoryBytes != null && u.memoryLimitBytes ? (
                        <span
                          className={
                            u.memoryBytes / u.memoryLimitBytes >= 0.9
                              ? 'block text-xs font-medium text-warn'
                              : 'block text-xs text-muted-foreground'
                          }
                        >
                          {t('usage.ofLimit', {
                            percent: percent((u.memoryBytes / u.memoryLimitBytes) * 100),
                            limit: readableBytes(u.memoryLimitBytes, locale),
                          })}
                        </span>
                      ) : null}
                    </TableCell>
                  )}
                  <TableCell className="text-sm">
                    {d ? (
                      <span className="flex flex-col gap-0.5">
                        <span
                          className={
                            d.status === 'failed'
                              ? 'font-medium text-error'
                              : d.status === 'running' || d.status === 'queued'
                                ? 'font-medium'
                                : undefined
                          }
                        >
                          {d.link ? (
                            <a
                              href={d.link}
                              target="_blank"
                              rel="noreferrer"
                              className="underline-offset-4 hover:underline"
                            >
                              {t(`deploy.${d.status || 'finished'}`)}
                            </a>
                          ) : (
                            t(`deploy.${d.status || 'finished'}`)
                          )}{' '}
                          {format.relativeTime(d.finishedAt ?? d.startedAt, now)}
                        </span>
                        {(d.commit || d.message) && (
                          <span className="max-w-72 truncate text-xs text-muted-foreground">
                            {d.commit ? <code>{d.commit.slice(0, 7)}</code> : null}
                            {d.commit && d.message ? ' ' : null}
                            {d.message}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">{t('deploy.none')}</span>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {!withUsage && manager && (
        <p className="text-sm text-muted-foreground">
          {t('usage.none')}{' '}
          <a href={docs} className="text-brand underline-offset-4 hover:underline">
            {t('usage.how')}
          </a>
        </p>
      )}
    </section>
  )
}
