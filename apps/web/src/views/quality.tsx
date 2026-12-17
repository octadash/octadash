import { QUALITY_KINDS, type QualityKind } from '@octadash/db'
import { ClipboardCheckIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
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
import type { QualityFinding } from '@/lib/quality'
import { services } from '@/server/context'
import { loadDataQuality } from '@/server/quality'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

const BADGE = { high: 'error', medium: 'warn', low: 'secondary' } as const

/** Reasons the ingest leaves data out (DISCARDS in apps/ingest/src/fates.ts) that have words. */
const REASONS = new Set([
  'personal_data',
  'dismissed_area',
  'too_large',
  'storage_unavailable',
  'storage_limit',
  'too_many_in_request',
  'heartbeat_output_head',
  'probe_unknown_monitor',
  'sampled',
  'drop_rule',
  'invalid_span_id',
])

/**
 * Data quality of some products (null: every one the person sees): whether
 * what they send can be trusted. What to fix first, then what each product
 * sends, each source, the delays, and what the ingest left out on purpose.
 */
export async function QualityView({
  orgId,
  projectIds,
  sourcesPath,
}: {
  orgId: string
  projectIds: string[] | null
  /** Where sources are added: the product's settings, or the overview of all. */
  sourcesPath: string
}) {
  const { db } = services()
  const [{ org }, t, format, projects] = await Promise.all([
    requireOrg(),
    getTranslations('quality'),
    getFormatter(),
    listProjects(db, orgId),
  ])
  const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const report = await loadDataQuality(orgId, shown)
  const several = shown.length > 1
  const nameOf = new Map(shown.map((p) => [p.id, p.name]))

  const header = (
    <div className="flex max-w-2xl flex-col gap-1">
      <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
    </div>
  )

  if (report.sources.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ClipboardCheckIcon />
            </EmptyMedia>
            <EmptyTitle>{t('noSources.title')}</EmptyTitle>
            <EmptyDescription>{t('noSources.body')}</EmptyDescription>
          </EmptyHeader>
          {canManage(org.role) && (
            <EmptyContent>
              <Button asChild>
                <Link href={sourcesPath}>{t('noSources.action')}</Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      </div>
    )
  }

  const kindLabel = (kind: QualityKind) => t(`kinds.${kind}`)
  const seconds = (s: number | null) => {
    if (s === null) return '—'
    if (s < 1) return t('underSecond')
    if (s < 120) return format.number(Math.round(s), { style: 'unit', unit: 'second' })
    if (s < 7200) return format.number(Math.round(s / 60), { style: 'unit', unit: 'minute' })
    return format.number(Math.round(s / 3600), { style: 'unit', unit: 'hour' })
  }
  const findingText = (f: QualityFinding) => {
    const v = { ...f.values }
    if (f.kind === 'kind_stopped') {
      v.what = kindLabel(String(v.what) as QualityKind)
      v.since = format.relativeTime(new Date(String(v.since)))
    }
    if (f.kind === 'test_data') v.where = t(`where.${v.where}`)
    return {
      title: t(`findings.${f.kind}.title`, v),
      fix: t(`findings.${f.kind}.fix`, v),
    }
  }
  const leftOut = report.products.flatMap((p) => p.leftOut.map((row) => ({ ...row, product: p })))

  return (
    <div className="flex flex-col gap-6">
      {header}

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('fix.title')}
            {report.findings.length > 0 && (
              <Badge variant="secondary">{report.findings.length}</Badge>
            )}
          </CardTitle>
          <CardDescription>{t('fix.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          {report.findings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('fix.none')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {report.findings.map((f, i) => {
                const text = findingText(f)
                return (
                  <li
                    // A finding has no id of its own; its place in the sorted list is stable on a render.
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    key={i}
                    className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={BADGE[f.severity]}>{t(`severity.${f.severity}`)}</Badge>
                      {several && (
                        <span className="text-sm text-muted-foreground">
                          {nameOf.get(f.projectId)}
                        </span>
                      )}
                      <span className="font-medium">{text.title}</span>
                    </div>
                    <p className="text-sm text-muted-foreground">{text.fix}</p>
                  </li>
                )
              })}
            </ul>
          )}
          {!report.counts && (
            <p className="mt-3 text-xs text-muted-foreground">{t('fix.noCounts')}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {t('coverage.title')}
            <InfoTip label={t('about', { name: t('coverage.title') })}>
              {t('coverage.info')}
            </InfoTip>
          </CardTitle>
          <CardDescription>{t('coverage.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('product')}</TableHead>
                {QUALITY_KINDS.map((kind) => (
                  <TableHead key={kind}>{kindLabel(kind)}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.products.map((p) => (
                <TableRow key={p.projectId}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  {QUALITY_KINDS.map((kind) => {
                    const c = p.coverage[kind]
                    return (
                      <TableCell key={kind} className="text-sm">
                        {c.last ? (
                          <span className="flex flex-col">
                            <span>{format.number(c.items)}</span>
                            <span className="text-xs text-muted-foreground">
                              {format.relativeTime(c.last)}
                            </span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t('coverage.never')}</span>
                        )}
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {t('delays.title')}
            <InfoTip label={t('about', { name: t('delays.title') })}>{t('delays.info')}</InfoTip>
          </CardTitle>
          <CardDescription>{t('delays.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('product')}</TableHead>
                <TableHead>{t('delays.events')}</TableHead>
                <TableHead>{t('delays.sent')}</TableHead>
                <TableHead>{t('delays.queue')}</TableHead>
                <TableHead>{t('delays.late')}</TableHead>
                <TableHead>{t('delays.ahead')}</TableHead>
                <TableHead>{t('delays.duplicates')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.products.map((p) => (
                <TableRow key={p.projectId}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell>{format.number(p.delay.events)}</TableCell>
                  <TableCell>
                    {t('delays.pair', {
                      median: seconds(p.delay.sentP50),
                      p95: seconds(p.delay.sentP95),
                    })}
                  </TableCell>
                  <TableCell>
                    {t('delays.pair', {
                      median: seconds(p.delay.queueP50),
                      p95: seconds(p.delay.queueP95),
                    })}
                  </TableCell>
                  <TableCell>{format.number(p.delay.late)}</TableCell>
                  <TableCell>{format.number(p.delay.future)}</TableCell>
                  <TableCell>
                    {format.number(p.duplicates)}
                    {p.sampled < 1 && (
                      <span className="ml-1 text-xs text-muted-foreground">
                        {t('delays.estimated')}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {t('sources.title')}
            <InfoTip label={t('about', { name: t('sources.title') })}>{t('sources.info')}</InfoTip>
          </CardTitle>
          <CardDescription>{t('sources.body', { month: report.month })}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                {several && <TableHead>{t('product')}</TableHead>}
                <TableHead>{t('sources.source')}</TableHead>
                <TableHead>{t('sources.last')}</TableHead>
                <TableHead>{t('sources.invalid')}</TableHead>
                <TableHead>{t('sources.refused')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.sources.map((s) => (
                <TableRow key={s.id}>
                  {several && <TableCell>{nameOf.get(s.projectId)}</TableCell>}
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell>
                    {s.last ? (
                      format.relativeTime(s.last)
                    ) : (
                      <span className="text-muted-foreground">{t('sources.nothing')}</span>
                    )}
                  </TableCell>
                  <TableCell>{report.counts ? format.number(s.invalid) : '—'}</TableCell>
                  <TableCell>
                    {report.counts ? format.number(s.overRate + s.overQuota) : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {t('leftOut.title')}
            <InfoTip label={t('about', { name: t('leftOut.title') })}>{t('leftOut.info')}</InfoTip>
          </CardTitle>
          <CardDescription>{t('leftOut.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          {leftOut.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('leftOut.none')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  {several && <TableHead>{t('product')}</TableHead>}
                  <TableHead>{t('leftOut.what')}</TableHead>
                  <TableHead>{t('leftOut.reason')}</TableHead>
                  <TableHead>{t('leftOut.items')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leftOut.map((row) => (
                  <TableRow key={`${row.product.projectId}:${row.kind}:${row.reason}`}>
                    {several && <TableCell>{row.product.name}</TableCell>}
                    <TableCell className="font-mono text-xs">{row.kind}</TableCell>
                    <TableCell className="text-sm">
                      {REASONS.has(row.reason) ? t(`reasons.${row.reason}`) : row.reason}
                    </TableCell>
                    <TableCell>{format.number(row.items)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
