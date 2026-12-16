import {
  countSecurityMonitors,
  type Finding,
  type FindingSeverity,
  lastSecurityRuns,
  listFindings,
} from '@octadash/db'
import { ShieldCheckIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { AcceptFindingDialog, UndoAcceptButton } from '@/components/finding-controls'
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
import { SECURITY_CHECKS } from '@/lib/security-checks'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { listProjects } from '@/server/visible'

const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low']
const RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const BADGE = {
  critical: 'error',
  high: 'error',
  medium: 'warn',
  low: 'secondary',
} as const

/**
 * Security of some products (null: every one): what the daily checks found
 * on their sites, APIs and domains, grouped by problem, so the same problem on
 * eight products is one card.
 */
export async function SecurityView({
  orgId,
  projectIds,
  path,
  uptimePath,
}: {
  orgId: string
  projectIds: string[] | null
  /** This page, for the forms to show it again. */
  path: string
  /** Where monitors are added: the product's Uptime, or the overview of all. */
  uptimePath: string
}) {
  const { db } = services()
  const [{ org }, t, format, projects, findings, monitors] = await Promise.all([
    requireOrg(),
    getTranslations('security'),
    getFormatter(),
    listProjects(db, orgId),
    listFindings(db, orgId, projectIds),
    countSecurityMonitors(db, orgId, projectIds),
  ])
  const manager = canManage(org.role)
  const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const names = new Map(shown.map((p) => [p.id, p.name]))
  const runs = await lastSecurityRuns(
    db,
    shown.map((p) => p.id),
  )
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
              <ShieldCheckIcon />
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
      </div>
    )
  }

  const active = findings.filter((f) => f.state !== 'accepted')
  const accepted = findings.filter((f) => f.state === 'accepted')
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
    SECURITY_CHECKS.has(check) ? t(`checks.${check}.${key}` as never) : key === 'title' ? check : ''

  const detailOf = (f: Finding) => {
    const d = f.detail as {
      cookies?: string[]
      days?: number
      expiresAt?: string
      problem?: string | null
      value?: string | null
      versions?: string[]
      cipher?: string
      bits?: number
    }
    if (f.check === 'domain_expiry' && typeof d.days === 'number' && d.expiresAt)
      return t('detail.expires', {
        days: d.days,
        date: format.dateTime(new Date(d.expiresAt), { dateStyle: 'medium' }),
      })
    if (d.cookies?.length) return t('detail.cookies', { names: d.cookies.join(', ') })
    if (f.check === 'tls_old' && d.versions?.length)
      return t('detail.tls_versions', {
        versions: format.list(d.versions.map((v) => v.replace('TLSv', 'TLS '))),
      })
    if (f.check === 'tls_cipher' && d.problem === 'anonymous') return t('detail.tls_anonymous')
    if (f.check === 'tls_cipher' && d.problem === 'no_forward_secrecy')
      return t('detail.tls_no_forward_secrecy', { cipher: d.cipher ?? '' })
    if (f.check === 'tls_key' && typeof d.bits === 'number')
      return t('detail.tls_key', { bits: d.bits })
    if (d.problem && d.problem !== 'missing' && (f.check === 'spf' || f.check === 'dmarc'))
      return t(`detail.${f.check}_${d.problem}` as never)
    return ''
  }

  const labels = {
    trigger: t('accept.trigger'),
    title: t('accept.title'),
    body: t('accept.body'),
    why: t('accept.why'),
    cancel: t('accept.cancel'),
  }

  const rows = (list: Finding[], acceptedList: boolean) => (
    <Table>
      <TableHeader>
        <TableRow>
          {several && <TableHead>{t('columns.product')}</TableHead>}
          <TableHead>{t('columns.asset')}</TableHead>
          <TableHead>{t('columns.severity')}</TableHead>
          <TableHead>{t(acceptedList ? 'columns.reason' : 'columns.since')}</TableHead>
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
              <TableCell className="max-w-xs">
                <span className="block font-mono text-xs break-all">{f.asset}</span>
                {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap items-center gap-1">
                  <Badge variant={BADGE[f.severity]}>{t(`severity.${f.severity}`)}</Badge>
                  {f.state === 'reopened' && <Badge variant="outline">{t('reopened')}</Badge>}
                </span>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {acceptedList
                  ? f.acceptedReason
                  : format.dateTime(f.firstSeenAt, { dateStyle: 'medium' })}
              </TableCell>
              {manager && (
                <TableCell className="text-right">
                  {acceptedList ? (
                    <UndoAcceptButton findingId={f.id} path={path} label={t('accept.undo')} />
                  ) : (
                    <AcceptFindingDialog findingId={f.id} path={path} labels={labels} />
                  )}
                </TableCell>
              )}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )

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

      {active.length === 0 && (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ShieldCheckIcon />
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

      {accepted.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('acceptedTitle')}</CardTitle>
            <CardDescription>{t('acceptedBody')}</CardDescription>
          </CardHeader>
          <CardContent>{rows(accepted, true)}</CardContent>
        </Card>
      )}
    </div>
  )
}
