import { ackMs, resolveMs } from '@octadash/db'
import { SirenIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { InfoTip } from '@/components/info-tip'
import { OpenIncidentDialog } from '@/components/open-incident'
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
import { duration } from '@/lib/duration'
import { titleKind, titleValues } from '@/lib/incident-title'
import { type PeriodChoice, periodHref } from '@/lib/period'
import { INCIDENTS_DEFAULT, loadIncidents, type Split } from '@/server/incidents'
import { PeriodNav, periodWords } from './period-nav'

/** The latest incidents listed under the numbers. */
const LIST_UP_TO = 50

/**
 * Incidents of some products (null: every one): every emergency and signal
 * that started in the period, how fast someone took it (MTTA) and how long it
 * lasted (MTTR), overall and by product, group, person and severity. Opening
 * one by hand starts here.
 */
export async function IncidentsView({
  orgId,
  projectIds,
  path,
  choice,
  scope,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/incidents", "/g/<slug>/incidents", "/p/<slug>/incidents". */
  path: string
  choice: PeriodChoice
  /** What the intro names: every product, a group or one product. */
  scope: { kind: 'all' } | { kind: 'group' | 'product'; name: string }
}) {
  const [data, t, locale] = await Promise.all([
    loadIncidents(orgId, projectIds, choice),
    getTranslations('incidents'),
    getLocale(),
  ])
  const words = await periodWords(data.period, data.timeZone)
  const span = (ms: number | null) => {
    if (ms === null) return '–'
    if (ms < 60_000) {
      return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'second',
        unitDisplay: 'short',
      }).format(Math.round(ms / 1000))
    }
    return duration(locale, ms)
  }
  const when = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: data.timeZone,
  })
  const intro =
    scope.kind === 'all'
      ? t('intro')
      : scope.kind === 'group'
        ? t('introGroup', { group: scope.name })
        : t('introOne', { product: scope.name })
  const several = data.products.length > 1

  const header = (
    <div className="flex flex-col items-start gap-4">
      <div className="flex max-w-2xl flex-col gap-1">
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{intro}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PeriodNav
          choice={choice}
          href={(next) => periodHref(path, next, INCIDENTS_DEFAULT)}
          timeZone={data.timeZone}
        />
        <OpenIncidentDialog products={data.products} variant="outline" />
      </div>
    </div>
  )

  if (data.rows.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SirenIcon />
            </EmptyMedia>
            <EmptyTitle>{t('empty.title', { period: words.in })}</EmptyTitle>
            <EmptyDescription>{t('empty.body')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <OpenIncidentDialog products={data.products} />
          </EmptyContent>
        </Empty>
      </div>
    )
  }

  const totals = data.totals
  const tiles = [
    {
      id: 'count',
      value: String(totals.count),
      note: t('tiles.countNote', {
        emergencies: data.rows.filter((r) => r.level === 'emergency').length,
        signals: data.rows.filter((r) => r.level === 'signal').length,
      }),
    },
    {
      id: 'mtta',
      value: span(totals.mttaMs),
      note: t('tiles.mttaNote', { taken: totals.taken, count: totals.count }),
    },
    {
      id: 'mttr',
      value: span(totals.mttrMs),
      note: t('tiles.mttrNote', { resolved: totals.resolved, open: totals.open }),
    },
    {
      id: 'nobody',
      value: String(totals.count - totals.taken),
      note: t('tiles.nobodyNote'),
    },
  ] as const

  const splitTable = <K,>(
    id: string,
    title: string,
    rows: Split<K>[],
    label: (s: Split<K>) => string,
  ) =>
    rows.length === 0 ? null : (
      <Card key={id}>
        <CardHeader>
          <CardTitle className="text-base">{title}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table aria-label={title}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(`columns.${id}`)}</TableHead>
                <TableHead className="text-right">{t('columns.count')}</TableHead>
                <TableHead className="text-right">{t('columns.taken')}</TableHead>
                <TableHead className="text-right">{t('columns.mtta')}</TableHead>
                <TableHead className="text-right">{t('columns.mttr')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={String(s.key)}>
                  <TableCell className="font-medium">{label(s)}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.stats.count}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.stats.taken}</TableCell>
                  <TableCell className="text-right tabular-nums">{span(s.stats.mttaMs)}</TableCell>
                  <TableCell className="text-right tabular-nums">{span(s.stats.mttrMs)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    )

  const te = await getTranslations('emergency')
  const tp = await getTranslations('postmortem')
  const listed = data.rows.slice(0, LIST_UP_TO)

  return (
    <div className="flex flex-col gap-6">
      {header}
      <section aria-label={t('numbers', { period: words.in })}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tiles.map((tile) => (
            <Card key={tile.id}>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1">
                  <CardTitle className="text-sm font-medium text-muted-foreground">
                    {t(`tiles.${tile.id}`)}
                  </CardTitle>
                  {(tile.id === 'mtta' || tile.id === 'mttr') && (
                    <InfoTip label={t('infoLabel')} title={t(`tiles.${tile.id}`)}>
                      {t(`tiles.${tile.id}Info`)}
                    </InfoTip>
                  )}
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="font-display text-3xl font-semibold tabular-nums">{tile.value}</p>
                <p className="text-xs text-muted-foreground">{tile.note}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        {several && splitTable('product', t('by.product'), data.byProduct, (s) => s.name)}
        {splitTable('group', t('by.group'), data.byGroup, (s) => s.name)}
        {splitTable('person', t('by.person'), data.byPerson, (s) =>
          s.key === null ? t('nobody') : s.name || t('someoneWhoLeft'),
        )}
        {splitTable('level', t('by.level'), data.byLevel, (s) => t(`levels.${s.key}`))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('list.title')}</CardTitle>
          {data.rows.length > LIST_UP_TO && (
            <p className="text-xs text-muted-foreground">
              {t('list.latest', { shown: LIST_UP_TO, count: data.rows.length })}
            </p>
          )}
        </CardHeader>
        <CardContent>
          <Table aria-label={t('list.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.started')}</TableHead>
                <TableHead>{t('columns.what')}</TableHead>
                <TableHead>{t('columns.level')}</TableHead>
                <TableHead>{t('columns.tookIt')}</TableHead>
                <TableHead className="text-right">{t('columns.lasted')}</TableHead>
                <TableHead>{t('columns.postmortem')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed.map((row) => {
                const product = data.names.products.get(row.project_id)
                const kind = titleKind(row.kind)
                const values = titleValues(
                  product?.name ?? '?',
                  (row.data ?? {}) as Record<string, unknown>,
                )
                const title = te(row.resolved_at ? `titlesOver.${kind}` : `titles.${kind}`, values)
                const taker = row.took_by
                  ? (data.names.people.get(row.took_by) ?? t('someoneWhoLeft'))
                  : null
                const lasted = resolveMs(row)
                return (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {when.format(row.started_at)}
                    </TableCell>
                    <TableCell>
                      {product ? (
                        <Link
                          href={`/p/${product.slug}/emergencies/${row.id}`}
                          className="text-brand underline underline-offset-2"
                        >
                          {title}
                        </Link>
                      ) : (
                        title
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={row.level === 'emergency' ? 'error' : 'secondary'}>
                        {t(`levels.${row.level}`)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {taker
                        ? t('tookAfter', { name: taker, after: span(ackMs(row)) })
                        : t('nobody')}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">
                      {lasted === null ? t('stillOpen') : span(lasted)}
                    </TableCell>
                    <TableCell>
                      {row.postmortem && product ? (
                        <Link
                          href={`/p/${product.slug}/emergencies/${row.id}/postmortem`}
                          className="text-brand underline underline-offset-2"
                        >
                          {tp(`status.${row.postmortem}`)}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">–</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
