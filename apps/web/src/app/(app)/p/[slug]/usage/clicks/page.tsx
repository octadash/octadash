import { type ClickedElement, clickReport } from '@octadash/db'
import { MousePointerClickIcon } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { services } from '@/server/context'
import { canManage, requireOrg } from '@/server/session'
import { getProjectBySlug } from '@/server/visible'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('clicks')
  return { title: `${t('title')} · Octadash` }
}

const PERIODS = [7, 30, 90] as const
const DAY = 86_400_000

/**
 * Clicks of one product's pages, where it captures them: the most clicked
 * controls, rage clicks and dead clicks, for every page or one.
 */
export default async function ClicksPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ page?: string; days?: string }>
}) {
  const { slug } = await params
  const search = await searchParams
  const days = PERIODS.find((d) => d === Number(search.days)) ?? 7
  const page = String(search.page ?? '').slice(0, 1000)
  const { org } = await requireOrg()
  const { db, clickhouse } = services()
  const project = await getProjectBySlug(db, org.id, slug)
  if (!project) notFound()
  const now = new Date()
  const [t, format, report] = await Promise.all([
    getTranslations('clicks'),
    getFormatter(),
    clickReport(clickhouse, {
      orgId: org.id,
      projectIds: [project.id],
      from: new Date(now.getTime() - days * DAY),
      to: now,
      path: page || null,
    }).catch(() => null),
  ])
  const base = `/p/${project.slug}/usage`
  const href = (next: { page?: string; days?: number }) => {
    const q = new URLSearchParams()
    const p = next.page ?? page
    const d = next.days ?? days
    if (p) q.set('page', p)
    if (d !== 7) q.set('days', String(d))
    const s = q.toString()
    return `${base}/clicks${s ? `?${s}` : ''}`
  }
  const number = (n: number) => format.number(n)
  const any = report && report.totals.clicks + report.totals.rage + report.totals.dead > 0

  const elements = (
    id: string,
    title: string,
    body: string,
    rows: ClickedElement[],
    empty: string,
    sessions: boolean,
  ) => (
    <Card aria-labelledby={id}>
      <CardHeader>
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        <CardDescription>{body}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.element')}</TableHead>
                {!page && <TableHead>{t('columns.page')}</TableHead>}
                <TableHead className="text-right">{t('columns.clicks')}</TableHead>
                <TableHead className="text-right">
                  {sessions ? t('columns.sessions') : t('columns.visitors')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={`${row.path}\u0000${row.selector}\u0000${row.text}`}>
                  <TableCell className="max-w-80">
                    <span className="flex flex-col">
                      <span className="truncate font-medium">{row.text || t('noText')}</span>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {row.selector}
                        {row.href ? ` → ${row.href}` : ''}
                      </span>
                    </span>
                  </TableCell>
                  {!page && (
                    <TableCell className="max-w-56">
                      <Link
                        href={href({ page: row.path })}
                        className="block truncate font-mono text-xs hover:underline"
                        aria-label={t('onlyPage', { page: row.path || '/' })}
                      >
                        {row.path || '/'}
                      </Link>
                    </TableCell>
                  )}
                  <TableCell className="text-right tabular-nums">{number(row.clicks)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {number(sessions ? row.sessions : row.visitors)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href={base} className="text-sm text-muted-foreground">
          ← {t('back')}
        </Link>
        <h1 className="flex items-center gap-1 font-display text-3xl font-semibold">
          {t('title')}
          <InfoTip label={t('infoLabel')} title={t('title')}>
            {t('info')}
          </InfoTip>
        </h1>
        <p className="text-sm text-muted-foreground">{t('intro', { product: project.name })}</p>
      </div>

      {!project.click_capture && !any ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MousePointerClickIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>{t('off.title')}</EmptyTitle>
            <EmptyDescription>
              {canManage(org.role) ? t('off.body') : t('off.bodyViewer')}
            </EmptyDescription>
          </EmptyHeader>
          {canManage(org.role) && (
            <Button asChild variant="outline" size="sm">
              <Link href={`${base}/setup#clicks`}>{t('off.turnOn')}</Link>
            </Button>
          )}
        </Empty>
      ) : (
        <>
          {!project.click_capture && (
            <p className="text-sm text-muted-foreground">{t('offKept')}</p>
          )}
          <form action={`${base}/clicks`} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="clicks-page" className="text-sm font-medium">
                {t('page')}
              </label>
              <NativeSelect id="clicks-page" name="page" defaultValue={page}>
                <NativeSelectOption value="">{t('allPages')}</NativeSelectOption>
                {(report?.pages ?? []).map((p) => (
                  <NativeSelectOption key={p.path} value={p.path}>
                    {p.path || '/'}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="clicks-days" className="text-sm font-medium">
                {t('period')}
              </label>
              <NativeSelect id="clicks-days" name="days" defaultValue={String(days)}>
                {PERIODS.map((d) => (
                  <NativeSelectOption key={d} value={String(d)}>
                    {t('lastDays', { days: d })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Button type="submit" variant="outline">
              {t('apply')}
            </Button>
          </form>

          {!report ? (
            <p className="text-sm text-muted-foreground">{t('unavailable')}</p>
          ) : !any ? (
            <p className="text-sm text-muted-foreground">{t('none', { days })}</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(
                  [
                    ['clicks', report.totals.clicks],
                    ['rage', report.totals.rage],
                    ['dead', report.totals.dead],
                    ['visitors', report.totals.visitors],
                  ] as const
                ).map(([key, value]) => (
                  <Card key={key} className="gap-1 py-4">
                    <CardContent className="flex flex-col gap-1">
                      <dt className="text-sm text-muted-foreground">{t(`totals.${key}`)}</dt>
                      <dd className="font-display text-2xl font-semibold tabular-nums">
                        {number(value)}
                      </dd>
                    </CardContent>
                  </Card>
                ))}
              </dl>
              <p className="-mt-3 text-xs text-muted-foreground">{t('totalsNote', { days })}</p>

              <Card aria-labelledby="clicks-pages-title">
                <CardHeader>
                  <h2 id="clicks-pages-title" className="text-base font-semibold">
                    {t('pages.title')}
                  </h2>
                  <CardDescription>{t('pages.body')}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('columns.page')}</TableHead>
                        <TableHead className="text-right">{t('columns.clicks')}</TableHead>
                        <TableHead className="text-right">{t('columns.rage')}</TableHead>
                        <TableHead className="text-right">{t('columns.dead')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {report.pages.map((p) => (
                        <TableRow key={p.path} aria-current={p.path === page ? 'true' : undefined}>
                          <TableCell className="max-w-80">
                            <Link
                              href={href({ page: p.path === page ? '' : p.path })}
                              className="block truncate font-mono text-xs hover:underline"
                              aria-label={
                                p.path === page
                                  ? t('allPagesAgain')
                                  : t('onlyPage', { page: p.path || '/' })
                              }
                            >
                              {p.path || '/'}
                            </Link>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number(p.clicks)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number(p.rage)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number(p.dead)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {elements(
                'clicks-top-title',
                t('top.title'),
                t('top.body'),
                report.top,
                t('top.empty'),
                false,
              )}
              {elements(
                'clicks-rage-title',
                t('rage.title'),
                t('rage.body'),
                report.rage,
                t('rage.empty'),
                true,
              )}
              {elements(
                'clicks-dead-title',
                t('dead.title'),
                t('dead.body'),
                report.dead,
                t('dead.empty'),
                true,
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
