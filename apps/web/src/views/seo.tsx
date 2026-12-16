import {
  countSecurityMonitors,
  type Finding,
  type FindingSeverity,
  lastSecurityRuns,
  listFindings,
  type SearchVisits,
  searchVisits,
} from '@octadash/db'
import { SearchCheckIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { AcceptFindingDialog, UndoAcceptButton } from '@/components/finding-controls'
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
import { SEO_CHECKS } from '@/lib/seo-checks'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'
import { SearchConsoleCard } from './seo-search-console'

const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low']
const RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const BADGE = {
  critical: 'error',
  high: 'error',
  medium: 'warn',
  low: 'secondary',
} as const

/**
 * SEO of some products (null: every one): what the daily checks found on the
 * pages Uptime watches, grouped by problem, and visits from search engines
 * against a usual week.
 */
export async function SeoView({
  orgId,
  projectIds,
  path,
  uptimePath,
}: {
  orgId: string
  projectIds: string[] | null
  /** This page, for the forms to show it again. */
  path: string
  /** Where page monitors are added. */
  uptimePath: string
}) {
  const { db, clickhouse } = services()
  const [{ org }, t, format, projects, findings, monitors] = await Promise.all([
    requireOrg(),
    getTranslations('seo'),
    getFormatter(),
    listProjects(db, orgId),
    listFindings(db, orgId, projectIds, undefined, 'seo'),
    countSecurityMonitors(db, orgId, projectIds, 'seo'),
  ])
  const manager = canManage(org.role)
  const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const names = new Map(shown.map((p) => [p.id, p.name]))
  const ids = shown.map((p) => p.id)
  const [runs, visits] = await Promise.all([
    lastSecurityRuns(db, ids, 'seo'),
    searchVisits(clickhouse, orgId, ids, new Date()).catch(() => [] as SearchVisits[]),
  ])
  const lastRun = [...runs.values()].sort((a, b) => b.getTime() - a.getTime())[0] ?? null
  const several = projectIds === null || projectIds.length > 1

  const header = (
    <div className="flex max-w-2xl flex-col gap-1">
      <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      {monitors > 0 && (
        <p className="text-xs text-muted-foreground">
          {lastRun ? t('lastRun', { when: format.relativeTime(lastRun) }) : t('firstRun')}
        </p>
      )}
    </div>
  )

  if (monitors === 0) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchCheckIcon />
            </EmptyMedia>
            <EmptyTitle>{t('noMonitors.title')}</EmptyTitle>
            <EmptyDescription>{t('noMonitors.body')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild>
              <Link href={uptimePath}>{t('noMonitors.action')}</Link>
            </Button>
          </EmptyContent>
        </Empty>
        <SearchConsoleCard orgId={orgId} projectIds={ids} manager={manager} />
      </div>
    )
  }

  const active = findings.filter((f) => f.state !== 'accepted')
  const aside = findings.filter((f) => f.state === 'accepted')
  const counts = Object.fromEntries(
    SEVERITIES.map((s) => [s, active.filter((f) => f.severity === s).length]),
  ) as Record<FindingSeverity, number>

  const groups = new Map<string, Finding[]>()
  for (const f of active) groups.set(f.check, [...(groups.get(f.check) ?? []), f])
  const ordered = [...groups.entries()].sort(
    ([, a], [, b]) =>
      Math.min(...a.map((f) => RANK[f.severity])) - Math.min(...b.map((f) => RANK[f.severity])) ||
      b.length - a.length,
  )

  const checkText = (check: string, key: 'title' | 'meaning' | 'fix') =>
    SEO_CHECKS.has(check) ? t(`checks.${check}.${key}` as never) : key === 'title' ? check : ''

  /** What the check saw, in a line: the pages, the canonical, the title's length. */
  const detailOf = (f: Finding) => {
    const d = f.detail as {
      count?: number
      read?: number
      pages?: (string | { url: string; status: number | null })[]
      links?: { url: string; status: number | null }[]
      canonical?: string
      length?: number
      missing?: string[]
      status?: number | null
      url?: string
      problem?: string | null
    }
    const urls = (list: (string | { url: string; status: number | null })[] = []) =>
      list
        .map((p) =>
          typeof p === 'string'
            ? p
            : `${p.url} (${p.status === null ? t('detail.noAnswer') : p.status})`,
        )
        .join(', ')
    if (d.links?.length)
      return t('detail.links', { count: d.count ?? 0, read: d.read ?? 0, list: urls(d.links) })
    if (d.pages?.length) return t('detail.pages', { count: d.count ?? 0, list: urls(d.pages) })
    if (f.check === 'canonical_elsewhere' && d.canonical)
      return t('detail.canonical', { url: d.canonical })
    if (f.check === 'title_length' && typeof d.length === 'number')
      return t('detail.titleLength', { length: d.length })
    if (f.check === 'open_graph_missing' && d.missing?.length)
      return t('detail.missing', { tags: d.missing.join(', ') })
    if (f.check === 'robots_error' && typeof d.status === 'number')
      return t('detail.status', { status: d.status })
    if (f.check === 'open_graph_image_broken' && d.url)
      return t('detail.image', {
        url: d.url,
        status: d.status === null || d.status === undefined ? t('detail.noAnswer') : d.status,
      })
    if (f.check === 'structured_data_invalid' && d.problem === 'type') return t('detail.noType')
    return ''
  }

  const labels = {
    trigger: t('aside.trigger'),
    title: t('aside.title'),
    body: t('aside.body'),
    why: t('aside.why'),
    cancel: t('aside.cancel'),
  }

  const rows = (list: Finding[], asideList: boolean) => (
    <Table>
      <TableHeader>
        <TableRow>
          {several && <TableHead>{t('columns.product')}</TableHead>}
          <TableHead>{t('columns.page')}</TableHead>
          <TableHead>{t('columns.severity')}</TableHead>
          <TableHead>{t(asideList ? 'columns.reason' : 'columns.since')}</TableHead>
          {manager && (
            <TableHead>
              <span className="sr-only">{t('columns.actions')}</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.map((f) => {
          const detail = detailOf(f)
          return (
            <TableRow key={f.id}>
              {several && <TableCell>{names.get(f.projectId) ?? ''}</TableCell>}
              <TableCell className="max-w-md">
                <span className="block font-mono text-xs break-all">{f.asset}</span>
                {detail && (
                  <span className="block text-xs break-all text-muted-foreground">{detail}</span>
                )}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap items-center gap-1">
                  <Badge variant={BADGE[f.severity]}>{t(`severity.${f.severity}`)}</Badge>
                  {f.state === 'reopened' && <Badge variant="outline">{t('reopened')}</Badge>}
                </span>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {asideList
                  ? f.acceptedReason
                  : format.dateTime(f.firstSeenAt, { dateStyle: 'medium' })}
              </TableCell>
              {manager && (
                <TableCell className="text-right">
                  {asideList ? (
                    <UndoAcceptButton
                      findingId={f.id}
                      path={path}
                      label={t('aside.undo')}
                      area="seo"
                    />
                  ) : (
                    <AcceptFindingDialog findingId={f.id} path={path} labels={labels} area="seo" />
                  )}
                </TableCell>
              )}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )

  const withVisits = visits.filter((v) => v.week > 0 || v.usualWeek > 0)

  return (
    <div className="flex flex-col gap-6">
      {header}

      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4" aria-label={t('countsLabel')}>
        {SEVERITIES.map((s) => (
          <li key={s}>
            <Card className="h-full">
              <CardContent className="flex flex-col gap-1">
                <span className="text-sm text-muted-foreground">{t(`severity.${s}`)}</span>
                <span className="font-display text-3xl font-semibold tabular-nums">
                  {counts[s]}
                </span>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {t('visits.title')}
            <InfoTip label={t('visits.infoLabel')} title={t('visits.title')}>
              {t('visits.info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {withVisits.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('visits.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  {several && <TableHead>{t('columns.product')}</TableHead>}
                  <TableHead className="text-right">{t('visits.week')}</TableHead>
                  <TableHead className="text-right">{t('visits.usual')}</TableHead>
                  <TableHead className="text-right">{t('visits.change')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {withVisits.map((v) => {
                  const change = v.usualWeek > 0 ? v.week / v.usualWeek - 1 : null
                  return (
                    <TableRow key={v.projectId}>
                      {several && <TableCell>{names.get(v.projectId) ?? ''}</TableCell>}
                      <TableCell className="text-right tabular-nums">
                        {format.number(v.week)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {format.number(v.usualWeek, { maximumFractionDigits: 0 })}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {change === null
                          ? '–'
                          : format.number(change, {
                              style: 'percent',
                              maximumFractionDigits: 0,
                              signDisplay: 'exceptZero',
                            })}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <SearchConsoleCard orgId={orgId} projectIds={ids} manager={manager} />

      {active.length === 0 && (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchCheckIcon />
            </EmptyMedia>
            <EmptyTitle>{t(lastRun ? 'clear.title' : 'waiting.title')}</EmptyTitle>
            <EmptyDescription>{t(lastRun ? 'clear.body' : 'waiting.body')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {ordered.map(([check, list]) => {
        const products = new Set(list.map((f) => f.projectId)).size
        return (
          <Card key={check}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {checkText(check, 'title')}
                {several && products > 1 && (
                  <Badge variant="secondary">{t('onProducts', { count: products })}</Badge>
                )}
              </CardTitle>
              <CardDescription>{checkText(check, 'meaning')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {checkText(check, 'fix') && (
                <details className="rounded-lg border border-border p-3 text-sm">
                  <summary className="cursor-pointer font-medium">{t('howToFix')}</summary>
                  <p className="mt-2 whitespace-pre-line text-muted-foreground">
                    {checkText(check, 'fix')}
                  </p>
                </details>
              )}
              {rows(list, false)}
            </CardContent>
          </Card>
        )
      })}

      {aside.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('asideTitle')}</CardTitle>
            <CardDescription>{t('asideBody')}</CardDescription>
          </CardHeader>
          <CardContent>{rows(aside, true)}</CardContent>
        </Card>
      )}
    </div>
  )
}
