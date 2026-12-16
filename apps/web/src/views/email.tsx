import { getOrganizationSettings, listConnections, listProjects } from '@octadash/db'
import { emailProvider } from '@octadash/integrations'
import { MailIcon } from 'lucide-react'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { EmailChart } from '@/components/email-chart'
import { InfoTip } from '@/components/info-tip'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
import { type PeriodChoice, periodHref, resolveChoice } from '@/lib/period'
import { services } from '@/server/context'
import { loadEmail } from '@/server/email'
import { PeriodNav, periodWords } from './period-nav'

export const EMAIL_DEFAULT = '7d' as const

/** Kinds of e-mail whose failure blocks people from getting in: shown first and named. */
const KEY_TAG =
  /welcome|boas|confirm|verif|password|senha|reset|magic|login|code|codigo|código|otp|invite|convite/i

/**
 * E-mail of some products (null: every one the person sees): what their
 * senders sent through Resend, Postmark or Amazon SES, how much arrived,
 * bounced or was marked as spam, each kind of e-mail apart (by its tag), the
 * last problems and the DKIM record of each sending domain.
 */
export async function EmailView({
  orgId,
  projectIds,
  path,
  choice,
  scope,
  manager,
}: {
  orgId: string
  projectIds: string[] | null
  path: string
  choice: PeriodChoice
  scope: { kind: 'all' } | { kind: 'group' | 'product'; name: string }
  manager: boolean
}) {
  const { db } = services()
  const [settings, projects, connections, t, locale, format] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listConnections(db, orgId),
    getTranslations('email'),
    getLocale(),
    getFormatter(),
  ])
  const timeZone = settings.timeZone
  const period = resolveChoice(choice, new Date(), timeZone)
  const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const data = await loadEmail(
    orgId,
    shown.map((p) => p.id),
    { from: period.from, to: period.to, timeZone, bucket: period.chart },
  )
  const words = await periodWords(period, timeZone)
  const emailConnections = connections.filter((c) => emailProvider(c.integration))
  const connectionName = new Map(emailConnections.map((c) => [c.id, c.name]))
  const productName = new Map(projects.map((p) => [p.id, p.name]))
  const now = new Date()
  const number = new Intl.NumberFormat(locale)
  const percent = (part: number, whole: number, digits = 1) =>
    whole > 0
      ? new Intl.NumberFormat(locale, {
          style: 'percent',
          maximumFractionDigits: digits,
        }).format(part / whole)
      : '–'
  const when = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  })
  const intro =
    scope.kind === 'all'
      ? t('intro')
      : scope.kind === 'group'
        ? t('introGroup', { group: scope.name })
        : t('introOne', { product: scope.name })
  const docs = `https://docs.octadash.com${locale === 'pt-BR' ? '/pt' : ''}/use/email`

  const header = (
    <div className="flex flex-col items-start gap-4">
      <div className="flex max-w-2xl flex-col gap-1">
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
          {intro}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}{' '}
            <a href={docs} target="_blank" rel="noreferrer" className="text-brand underline">
              {t('docs')}
            </a>
          </InfoTip>
        </p>
      </div>
      <PeriodNav
        choice={choice}
        href={(next) => periodHref(path, next, EMAIL_DEFAULT)}
        timeZone={timeZone}
      />
    </div>
  )

  if (data.senders.length === 0) {
    const none = emailConnections.length === 0
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MailIcon />
            </EmptyMedia>
            <EmptyTitle>{none ? t('empty.title') : t('noSenders.title')}</EmptyTitle>
            <EmptyDescription>{none ? t('empty.body') : t('noSenders.body')}</EmptyDescription>
          </EmptyHeader>
          {manager && (
            <EmptyContent>
              <Link
                href="/settings/integrations#email-title"
                className="text-sm font-medium text-brand underline-offset-4 hover:underline"
              >
                {none ? t('empty.connect') : t('noSenders.assign')}
              </Link>
            </EmptyContent>
          )}
        </Empty>
      </div>
    )
  }

  const totals = data.totals
  const problems = totals.bounced + totals.complained + totals.failed
  const tiles = [
    totals.sent === null
      ? { id: 'delivered', value: number.format(totals.delivered), note: t('tiles.deliveredOnly') }
      : {
          id: 'sent',
          value: number.format(totals.sent),
          note: t('tiles.sentNote', {
            delivered: percent(totals.delivered, totals.sent),
          }),
        },
    {
      id: 'bounced',
      value: percent(totals.hardBounced, totals.base),
      note: t('tiles.bouncedNote', { hard: totals.hardBounced, all: totals.bounced }),
    },
    {
      id: 'complained',
      value: percent(totals.complained, totals.base, 2),
      note: t('tiles.complainedNote', { count: totals.complained }),
    },
    {
      id: 'failed',
      value: number.format(totals.failed + totals.suppressed),
      note: t('tiles.failedNote', { delayed: totals.delayed, unsubscribed: totals.unsubscribed }),
    },
  ]
  const tags = [...data.tags].sort(
    (a, b) => Number(KEY_TAG.test(b.tag)) - Number(KEY_TAG.test(a.tag)),
  )
  const points = data.series.map((b) => ({
    at: b.at.toISOString(),
    delivered: b.delivered,
    problems: b.bounced + b.complained + b.failed,
  }))
  const tick = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: period.chart === 'hour' ? 'short' : undefined,
    timeZone,
  })
  const dkimText = (s: (typeof data.senders)[number]) =>
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.sender)
      ? t('dkim.notDomain')
      : !s.dkimSelector
        ? t('dkim.noSelector')
        : !s.dkimStatus
          ? t('dkim.waiting', { selector: s.dkimSelector })
          : t(`dkim.${s.dkimStatus}`, { selector: s.dkimSelector })

  return (
    <div className="flex flex-col gap-6">
      {header}

      <section aria-label={t('numbers', { period: words.in })}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tiles.map((tile) => (
            <Card key={tile.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {t(`tiles.${tile.id}`)}
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <span className="font-display text-3xl font-semibold tabular-nums">
                  {tile.value}
                </span>
                <span className="text-xs text-muted-foreground">{tile.note}</span>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t('marks')}</p>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('chart.title', { period: words.in })}</CardTitle>
        </CardHeader>
        <CardContent>
          {points.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('chart.empty')}</p>
          ) : (
            <>
              <EmailChart
                points={points}
                labels={{ delivered: t('chart.delivered'), problems: t('chart.problems') }}
                locale={locale}
                timeZone={timeZone}
                span={period.span}
              />
              <table className="sr-only">
                <caption>{t('chart.title', { period: words.in })}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('chart.when')}</th>
                    <th scope="col">{t('chart.delivered')}</th>
                    <th scope="col">{t('chart.problems')}</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <tr key={p.at}>
                      <td>{tick.format(new Date(p.at))}</td>
                      <td>{p.delivered}</td>
                      <td>{p.problems}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-1 text-base">
            {t('kinds.title')}
            <InfoTip label={t('kinds.infoLabel')} title={t('kinds.title')}>
              {t('kinds.info')}
            </InfoTip>
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table aria-label={t('kinds.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('kinds.tag')}</TableHead>
                <TableHead className="text-right">{t('kinds.sent')}</TableHead>
                <TableHead className="text-right">{t('kinds.delivered')}</TableHead>
                <TableHead className="text-right">{t('kinds.bounced')}</TableHead>
                <TableHead className="text-right">{t('kinds.complained')}</TableHead>
                <TableHead>{t('kinds.last')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tags.map((row) => {
                const trouble = row.hardBounced + row.complained + row.failed > 0
                return (
                  <TableRow key={row.tag || '-'}>
                    <TableCell className="font-medium">
                      {row.tag || (
                        <span className="text-muted-foreground">{t('kinds.untagged')}</span>
                      )}
                      {KEY_TAG.test(row.tag) && (
                        <Badge variant="secondary" className="ml-2">
                          {t('kinds.key')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.sent === null ? '–' : number.format(row.sent)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(row.delivered)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(row.bounced)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {number.format(row.complained)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {row.lastDeliveredAt
                        ? t('kinds.lastAt', { time: format.relativeTime(row.lastDeliveredAt, now) })
                        : t('kinds.never')}
                      {trouble && row.lastProblemAt && (
                        <span className="block text-xs text-error">
                          {t('kinds.lastProblem', {
                            time: format.relativeTime(row.lastProblemAt, now),
                          })}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">{t('problems.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {data.problems.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('problems.empty', { period: words.in })}
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border text-sm">
                {data.problems.map((p) => (
                  <li
                    key={`${p.at.toISOString()}-${p.connectionId}-${p.sender}-${p.type}-${p.recipientDomain}-${p.subject}`}
                    className="flex flex-col gap-0.5 py-2"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={
                          p.type === 'bounced' && p.bounce !== 'hard' ? 'secondary' : 'destructive'
                        }
                      >
                        {t(`problems.types.${p.type}`, { bounce: p.bounce || 'soft' })}
                      </Badge>
                      <span className="text-muted-foreground">{when.format(p.at)}</span>
                      {p.tag && <span className="font-medium">{p.tag}</span>}
                      {p.recipientDomain && (
                        <span className="text-muted-foreground">
                          {t('problems.to', { domain: p.recipientDomain })}
                        </span>
                      )}
                    </span>
                    {p.subject && <span className="truncate">{p.subject}</span>}
                    {p.detail && (
                      <span className="text-xs break-words text-muted-foreground">{p.detail}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-1 text-base">
                {t('domains.title')}
                <InfoTip label={t('domains.infoLabel')} title={t('domains.title')}>
                  {t('domains.info')}
                </InfoTip>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.domains.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('domains.empty')}</p>
              ) : (
                <ul className="flex flex-col gap-1 text-sm">
                  {data.domains.map((d) => (
                    <li key={d.domain} className="flex justify-between gap-3">
                      <span className="truncate">{d.domain}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {t('domains.count', { problems: d.problems, base: d.base })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-1 text-base">
                {t('senders.title')}
                <InfoTip label={t('senders.infoLabel')} title={t('senders.title')}>
                  {t('senders.info')}
                </InfoTip>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-3 text-sm">
                {data.senders.map((s) => (
                  <li key={`${s.connectionId}|${s.sender}`} className="flex flex-col gap-0.5">
                    <span className="font-medium break-all">{s.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {[
                        connectionName.get(s.connectionId),
                        scope.kind !== 'product' && s.projectId
                          ? productName.get(s.projectId)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <span
                      className={
                        s.dkimStatus === 'missing' || s.dkimStatus === 'weak'
                          ? 'text-xs font-medium text-error'
                          : 'text-xs'
                      }
                    >
                      {dkimText(s)}
                    </span>
                    {manager && (
                      <Link
                        href={`/settings/integrations/${s.connectionId}`}
                        className="w-fit text-xs text-brand underline-offset-4 hover:underline"
                      >
                        {t('senders.manage')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
      {problems === 0 && totals.base > 0 && (
        <p className="sr-only" role="status">
          {t('allGood', { period: words.in })}
        </p>
      )}
    </div>
  )
}
