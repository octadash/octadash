import {
  type CodeRepo,
  countSecurityMonitors,
  type Finding,
  type FindingSeverity,
  lastSecurityRuns,
  listCodeHosts,
  listCodeRepos,
  listDomainProofs,
  listFindings,
  listProjectDomains,
  listSubdomains,
  loginEventCandidates,
  loginFailureTotals,
  type Subdomain,
} from '@octadash/db'
import { ShieldCheckIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { setCodeReposAction } from '@/actions/security'
import { ConnectCodeHostDialog, RemoveCodeHostDialog } from '@/components/code-host-dialogs'
import { DomainProofs, type DomainRow } from '@/components/domain-proofs'
import { AcceptFindingDialog, UndoAcceptButton } from '@/components/finding-controls'
import { InfoTip } from '@/components/info-tip'
import { LoginEventDialog } from '@/components/login-event-dialog'
import { SubdomainList, type SubdomainRow } from '@/components/subdomain-list'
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
import { CODE_HOST_NAMES } from '@/lib/code-hosts'
import { SECURITY_CHECKS } from '@/lib/security-checks'
import { services } from '@/server/context'
import { canManage, isOwner, requireOrg } from '@/server/session'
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
  const [{ org }, t, format, projects, findings, monitors, subdomains] = await Promise.all([
    requireOrg(),
    getTranslations('security'),
    getFormatter(),
    listProjects(db, orgId),
    listFindings(db, orgId, projectIds),
    countSecurityMonitors(db, orgId, projectIds),
    listSubdomains(db, orgId, projectIds),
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
      provider?: string | null
      target?: string
      urls?: string[]
      service?: string
      ip?: string
      advisories?: { id: string; aliases?: string[]; summary?: string }[]
      fixed?: string[]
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
    if (f.check === 'orphan_subdomain' && d.target)
      return d.provider
        ? t('detail.orphan', { provider: d.provider, target: d.target })
        : t('detail.orphanDomain', { target: d.target })
    if (f.check === 'vulnerable_dependency' && d.advisories?.length) {
      const first = d.advisories[0]
      const name = first ? [first.id, ...(first.aliases ?? []).slice(0, 1)].join(', ') : ''
      const text = t('detail.dependency', {
        advisory: `${name}${first?.summary ? `: ${first.summary}` : ''}`,
        more: d.advisories.length - 1,
      })
      return d.fixed?.length
        ? `${text} ${t('detail.fixedIn', { versions: d.fixed.join(', ') })}`
        : `${text} ${t('detail.noFix')}`
    }
    if (f.check === 'open_port' && d.service && d.ip)
      return t('detail.open_port', { service: d.service, ip: d.ip })
    if (d.urls?.length) return t('detail.urls', { urls: d.urls.join(', ') })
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

      <ReposSection
        orgId={orgId}
        projectIds={projectIds}
        products={projects.map((p) => ({ id: p.id, name: p.name }))}
        path={path}
        canEdit={manager}
      />

      <LoginsSection
        orgId={orgId}
        products={shown.map((p) => ({ id: p.id, name: p.name }))}
        several={several}
        path={path}
        canEdit={manager}
      />

      <DomainsSection
        orgId={orgId}
        projectIds={projectIds}
        path={path}
        canEdit={manager}
        canConfirm={isOwner(org.role) && !services().env.OCTADASH_OPEN_SIGNUP}
      />

      <SubdomainsSection
        subdomains={subdomains}
        products={projects.map((p) => ({ id: p.id, name: p.name }))}
        path={path}
        canEdit={manager}
      />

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

/**
 * Repositories, for vulnerable dependencies: the GitHub tokens connected, and
 * each repository they reach with its product (none until a person picks it)
 * and what the last read of its lockfiles found.
 */
async function ReposSection({
  orgId,
  projectIds,
  products,
  path,
  canEdit,
}: {
  orgId: string
  projectIds: string[] | null
  products: { id: string; name: string }[]
  path: string
  canEdit: boolean
}) {
  const { db } = services()
  const [t, ts, format, hosts, repos] = await Promise.all([
    getTranslations('security.repos'),
    getTranslations('security'),
    getFormatter(),
    listCodeHosts(db, orgId),
    listCodeRepos(db, orgId, projectIds),
  ])
  const names = new Map(products.map((p) => [p.id, p.name]))
  const read = (r: CodeRepo) =>
    r.scanError
      ? t('readFailed', { error: r.scanError })
      : r.scannedAt
        ? t('read', {
            files: r.lockfiles.length,
            packages: r.packages,
            when: format.relativeTime(r.scannedAt),
          })
        : r.projectId
          ? t('notReadYet')
          : t('readAfterAssign')
  const row = (r: CodeRepo) => ({
    id: r.id,
    host: r.fullName,
    owner: r.ignored
      ? ts('subdomains.ignored')
      : r.projectId
        ? (names.get(r.projectId) ?? '')
        : ts('subdomains.notAssigned'),
    isNew: false,
    firstSeen: read(r),
  })
  const open = repos.filter((r) => r.projectId === null && !r.ignored)
  const labels = {
    host: t('repo'),
    owner: ts('subdomains.owner'),
    firstSeen: t('lastRead'),
    isNew: '',
    pick: ts('subdomains.pick'),
    target: ts('subdomains.target'),
    choose: ts('subdomains.choose'),
    ignore: ts('subdomains.ignore'),
    none: ts('subdomains.none'),
    apply: ts('subdomains.apply'),
    done: ts('subdomains.done'),
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t('title')}
          <InfoTip label={t('infoLabel')}>{t('info')}</InfoTip>
          {open.length > 0 && (
            <Badge variant="secondary">{ts('subdomains.openCount', { count: open.length })}</Badge>
          )}
        </CardTitle>
        <CardDescription>{t('body')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {hosts.length === 0 ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
            {canEdit && <ConnectCodeHostDialog path={path} />}
          </div>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {hosts.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm"
                >
                  <span className="font-medium">
                    {CODE_HOST_NAMES[h.kind]} · {h.name}
                  </span>
                  {h.baseUrl && (
                    <span className="text-xs text-muted-foreground">{new URL(h.baseUrl).host}</span>
                  )}
                  <span className="font-mono text-xs text-muted-foreground">…{h.keyHint}</span>
                  {h.status === 'failing' ? (
                    <Badge variant="error">{t('failing')}</Badge>
                  ) : (
                    <Badge variant="secondary">
                      {h.syncedAt
                        ? t('synced', { when: format.relativeTime(h.syncedAt) })
                        : t('waiting')}
                    </Badge>
                  )}
                  {h.lastError && (
                    <span className="basis-full text-xs text-muted-foreground">{h.lastError}</span>
                  )}
                  {canEdit && (
                    <span className="ml-auto">
                      <RemoveCodeHostDialog
                        id={h.id}
                        name={`${CODE_HOST_NAMES[h.kind]} · ${h.name}`}
                        path={path}
                      />
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {canEdit && (
              <div>
                <ConnectCodeHostDialog path={path} />
              </div>
            )}
            {repos.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noRepos')}</p>
            ) : (
              <SubdomainList
                rows={repos.map(row)}
                products={products}
                path={path}
                canEdit={canEdit}
                showOwner
                labels={labels}
                action={setCodeReposAction}
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Failed logins per product: the event each one sends when a login fails
 * (picked by a person, never guessed), and how many came in the last 24 hours
 * and 7 days. The "Spike of failed logins" signal reads the same event.
 */
async function LoginsSection({
  orgId,
  products,
  several,
  path,
  canEdit,
}: {
  orgId: string
  products: { id: string; name: string }[]
  several: boolean
  path: string
  canEdit: boolean
}) {
  const { db, clickhouse } = services()
  const t = await getTranslations('security.logins')
  const format = await getFormatter()
  const ids = products.map((p) => p.id)
  const events = new Map(
    ids.length === 0
      ? []
      : (
          await db
            .selectFrom('project')
            .select(['id', 'login_failed_event'])
            .where('org_id', '=', orgId)
            .where('id', 'in', ids)
            .execute()
        ).map((row) => [row.id, row.login_failed_event]),
  )
  const chosen = ids.flatMap((id) => {
    const event = events.get(id)
    return event ? [{ projectId: id, event }] : []
  })
  const now = new Date()
  const [totals, candidates] = await Promise.all([
    loginFailureTotals(clickhouse, orgId, chosen, now).catch(() => new Map()),
    canEdit
      ? loginEventCandidates(clickhouse, orgId, ids, now).catch(() => new Map<string, string[]>())
      : Promise.resolve(new Map<string, string[]>()),
  ])
  const dialog = (p: { id: string; name: string }) =>
    canEdit ? (
      <LoginEventDialog
        projectId={p.id}
        product={p.name}
        current={events.get(p.id) ?? null}
        candidates={candidates.get(p.id) ?? []}
        path={path}
      />
    ) : null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('title')}
          <InfoTip label={t('infoLabel')}>{t('info')}</InfoTip>
        </CardTitle>
        <CardDescription>{t('body')}</CardDescription>
      </CardHeader>
      <CardContent>
        {!several && products[0] && !events.get(products[0].id) ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              {(candidates.get(products[0].id) ?? []).length > 0
                ? t('emptyWithCandidates')
                : t('empty')}
            </p>
            {dialog(products[0])}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {several && <TableHead>{t('columns.product')}</TableHead>}
                <TableHead>{t('columns.event')}</TableHead>
                <TableHead className="text-right">{t('columns.day')}</TableHead>
                <TableHead className="text-right">{t('columns.week')}</TableHead>
                {canEdit && (
                  <TableHead>
                    <span className="sr-only">{t('columns.actions')}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => {
                const event = events.get(p.id)
                const total = totals.get(p.id)
                return (
                  <TableRow key={p.id}>
                    {several && <TableCell>{p.name}</TableCell>}
                    <TableCell>
                      {event ? (
                        <span className="font-mono text-xs">{event}</span>
                      ) : (
                        <span className="text-sm text-muted-foreground">{t('notChosen')}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {event && total ? format.number(total.day) : '–'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {event && total ? format.number(total.week) : '–'}
                    </TableCell>
                    {canEdit && <TableCell className="text-right">{dialog(p)}</TableCell>}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * The subdomains found in certificate transparency logs: the ones nobody
 * assigned first, open, then the assigned and set aside ones, folded.
 */
async function SubdomainsSection({
  subdomains,
  products,
  path,
  canEdit,
}: {
  subdomains: Subdomain[]
  products: { id: string; name: string }[]
  path: string
  canEdit: boolean
}) {
  const [t, format] = await Promise.all([getTranslations('security'), getFormatter()])
  const names = new Map(products.map((p) => [p.id, p.name]))
  const row = (s: Subdomain): SubdomainRow => ({
    id: s.id,
    host: s.host,
    owner: s.ignored
      ? t('subdomains.ignored')
      : s.projectId
        ? (names.get(s.projectId) ?? '')
        : t('subdomains.notAssigned'),
    isNew: s.isNew && s.projectId === null && !s.ignored,
    firstSeen: format.dateTime(s.firstSeenAt, { dateStyle: 'medium' }),
  })
  const open = subdomains.filter((s) => s.projectId === null && !s.ignored)
  const done = subdomains.filter((s) => s.projectId !== null || s.ignored)
  const labels = {
    host: t('subdomains.host'),
    owner: t('subdomains.owner'),
    firstSeen: t('subdomains.firstSeen'),
    isNew: t('subdomains.new'),
    pick: t('subdomains.pick'),
    target: t('subdomains.target'),
    choose: t('subdomains.choose'),
    ignore: t('subdomains.ignore'),
    none: t('subdomains.none'),
    apply: t('subdomains.apply'),
    done: t('subdomains.done'),
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t('subdomains.title')}
          {open.length > 0 && (
            <Badge variant="secondary">{t('subdomains.openCount', { count: open.length })}</Badge>
          )}
        </CardTitle>
        <CardDescription>{t('subdomains.body')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {subdomains.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('subdomains.empty')}</p>
        ) : open.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('subdomains.allAssigned')}</p>
        ) : (
          <SubdomainList
            rows={open.map(row)}
            products={products}
            path={path}
            canEdit={canEdit}
            showOwner={false}
            labels={labels}
          />
        )}
        {done.length > 0 && (
          <details className="rounded-lg border border-border p-3 text-sm">
            <summary className="cursor-pointer font-medium">
              {t('subdomains.assignedTitle', { count: done.length })}
            </summary>
            <div className="mt-3">
              <SubdomainList
                rows={done.map(row)}
                products={products}
                path={path}
                canEdit={canEdit}
                showOwner
                labels={labels}
              />
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * The domains the monitors use, and whether each is proved to be the
 * organization's: what the active checks (exposed files, open ports) will
 * need. The passive checks never do.
 */
async function DomainsSection({
  orgId,
  projectIds,
  path,
  canEdit,
  canConfirm,
}: {
  orgId: string
  projectIds: string[] | null
  path: string
  canEdit: boolean
  canConfirm: boolean
}) {
  const { db } = services()
  const [t, format, domains] = await Promise.all([
    getTranslations('security'),
    getFormatter(),
    listProjectDomains(db, orgId, projectIds),
  ])
  if (domains.length === 0) return null
  const proofs = await listDomainProofs(db, orgId, domains)
  const day = (d: Date) => format.dateTime(d, { dateStyle: 'medium' })
  const rows: DomainRow[] = domains.map((domain) => {
    const proof = proofs.get(domain)
    const state: DomainRow['state'] = proof?.verifiedAt
      ? (proof.method ?? 'dns')
      : proof
        ? 'pending'
        : 'none'
    return {
      domain,
      state,
      record: proof?.record ?? null,
      title: t('domains.title', { domain }),
      when: proof?.verifiedAt
        ? t('domains.since', { date: day(proof.verifiedAt) })
        : proof?.checkedAt
          ? t('domains.lastLooked', { date: format.relativeTime(proof.checkedAt) })
          : '',
    }
  })
  const proved = rows.filter((r) => r.state === 'dns' || r.state === 'owner').length
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t('domains.heading')}
          <Badge variant="secondary">{t('domains.count', { proved, total: rows.length })}</Badge>
        </CardTitle>
        <CardDescription>{t('domains.intro')}</CardDescription>
      </CardHeader>
      <CardContent>
        <DomainProofs
          rows={rows}
          path={path}
          canEdit={canEdit}
          canConfirm={canConfirm}
          labels={{
            domain: t('domains.domain'),
            state: t('domains.state'),
            actions: t('columns.actions'),
            states: {
              dns: t('domains.states.dns'),
              owner: t('domains.states.owner'),
              pending: t('domains.states.pending'),
              none: t('domains.states.none'),
            },
            prove: t('domains.prove'),
            details: t('domains.details'),
            body: t('domains.body'),
            name: t('domains.name'),
            value: t('domains.value'),
            copy: t('domains.copy'),
            copied: t('domains.copied'),
            check: t('domains.check'),
            confirm: t('domains.confirm'),
            confirmBody: t('domains.confirmBody'),
            remove: t('domains.remove'),
            close: t('domains.close'),
          }}
        />
      </CardContent>
    </Card>
  )
}
