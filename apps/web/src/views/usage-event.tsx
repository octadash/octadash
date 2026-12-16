import { ArrowLeftIcon, CheckIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { ChartDialog } from '@/components/chart-forms'
import { InfoTip } from '@/components/info-tip'
import { MetricSeriesChart } from '@/components/metric-series-chart'
import { SourceFilter } from '@/components/source-filter'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { UsageEventForm } from '@/components/usage-event-form'
import { OPS_WITH_VALUE } from '@/lib/event-alerts'
import { choiceEntries } from '@/lib/period'
import { USAGE_DEFAULT, usageHref } from '@/lib/usage'
import { type UsageEventState, usageEventHref } from '@/lib/usage-event'
import { loadUsageEvent } from '@/server/usage-event'
import { PeriodNav, periodWords } from './period-nav'
import { chartSummary } from './saved-charts'

/**
 * One event of Product usage: how many and who in the period, per hour (per
 * day past a week), filtered by its properties and split by one of them, with
 * the values that make it up. A value opens the event filtered by it.
 */
export async function UsageEventView({
  orgId,
  projectIds,
  usagePath,
  state,
  group,
  product,
}: {
  orgId: string
  projectIds: string[] | null
  /** "/all/usage", "/g/<slug>/usage", "/p/<slug>/usage". */
  usagePath: string
  state: UsageEventState
  group?: string
  product?: { name: string; slug: string }
}) {
  const [data, t, a, c, locale] = await Promise.all([
    loadUsageEvent(orgId, projectIds, state),
    getTranslations('usageEvent'),
    getTranslations('eventAlerts'),
    getTranslations('charts'),
    getLocale(),
  ])
  const path = `${usagePath}/event`
  const href = (change: Partial<UsageEventState>) => usageEventHref(path, state, change)
  const words = await periodWords(data.period, data.timeZone)
  const number = new Intl.NumberFormat(locale)
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const { breakdown } = data
  const back = usageHref(
    usagePath,
    {
      period: state.period,
      metric: 'active',
      q: '',
      show: 25,
      source: state.source,
      client: null,
      segment: null,
    },
    {},
  )
  const scope = product
    ? t('scopeOne', { product: product.name })
    : group
      ? t('scopeGroup', { group })
      : t('scopeAll')
  const filterText = state.filters
    .map((f) =>
      [f.property, a(`ops.${f.op}`), OPS_WITH_VALUE.has(f.op) ? f.value : '']
        .filter(Boolean)
        .join(' '),
    )
    .join(t('and'))
  const valueLabel = (value: string | null) => (value === null ? t('missing') : value || t('empty'))
  const lines = breakdown.lines.map((line) => ({
    label: line.other ? t('other') : line.value === undefined ? state.name : valueLabel(line.value),
    points: line.points.map((p) => ({ at: p.at.toISOString(), value: p.count })),
  }))
  const setupHref = product ? `/p/${product.slug}/usage/setup#alerts` : null

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            href={back}
            className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
            {t('back')}
          </Link>
          <h1 className="flex flex-wrap items-center gap-2 font-display text-3xl font-semibold">
            <span className="font-mono break-all">{state.name}</span>
            {data.key && (
              <Badge variant="secondary">
                <CheckIcon aria-hidden />
                {t('key')}
              </Badge>
            )}
          </h1>
          <p className="text-sm text-muted-foreground">
            {scope} {words.in}
            {filterText && <> · {t('where', { filters: filterText })}</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodNav
            choice={state.period}
            href={(period) => href({ period })}
            timeZone={data.timeZone}
            kept={{ area: 'events', projectIds: data.projects.map((p) => p.id) }}
          />
          <SourceFilter
            label={t('source')}
            all={t('allSources')}
            allHref={href({ source: null })}
            current={data.source?.id ?? null}
            options={data.sources.map((s) => ({ ...s, href: href({ source: s.id }) }))}
          />
          {data.projects.length === 1 && data.projects[0] && (
            <ChartDialog
              chart={{
                slug: data.projects[0].slug,
                name: state.by
                  ? c('defaultNameBy', { event: state.name, by: state.by })
                  : state.name,
                source: 'event',
                subject: state.name,
                measure: 'count',
                property: null,
                filters: state.filters,
                by: state.by,
                display: 'line',
                period: state.period.id === 'custom' ? USAGE_DEFAULT : state.period.id,
                onOverview: false,
                onTv: false,
              }}
              measures={['count', 'people', 'sum']}
              properties={data.properties.map((p) => p.key)}
              summary={chartSummary(
                { subject: state.name, filters: state.filters, by: state.by },
                c,
                a,
              )}
            />
          )}
        </div>
      </div>

      {!data.complete && (
        <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          {t('incomplete')}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>
              <h2 className="text-sm font-semibold">{t('lookAt')}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {state.by !== 'client' && data.properties.some((p) => p.key === 'client') && (
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link href={href({ by: 'client' })}>{t('byClient')}</Link>
                </Button>
              </div>
            )}
            <UsageEventForm
              path={path}
              hidden={[
                ['name', state.name],
                ...choiceEntries(state.period, USAGE_DEFAULT),
                ...(state.source ? ([['source', state.source]] as [string, string][]) : []),
              ]}
              properties={data.properties.map((p) => p.key)}
              by={state.by}
              filters={state.filters}
            />
            <p className="border-t pt-3 text-xs text-muted-foreground">
              {data.alerts > 0 ? t('alerts', { count: data.alerts }) : t('noAlerts')}{' '}
              {setupHref && (
                <Link href={setupHref} className="text-brand underline underline-offset-2">
                  {t('alertsLink')}
                </Link>
              )}
            </p>
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
          <section aria-label={t('totals')} className="grid grid-cols-2 gap-3 sm:gap-4">
            <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
              <span className="text-sm text-muted-foreground">{t('count')}</span>
              <span className="font-display text-2xl font-semibold tabular-nums">
                {number.format(breakdown.count)}
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-4">
              <span className="flex items-center gap-1 text-sm text-muted-foreground">
                {t('people')}
                <InfoTip label={t('peopleInfoLabel')} title={t('people')}>
                  {t('peopleInfo')}
                </InfoTip>
              </span>
              <span className="font-display text-2xl font-semibold tabular-nums">
                {number.format(breakdown.people)}
              </span>
            </div>
          </section>

          {breakdown.count === 0 ? (
            <Card>
              <CardContent className="flex flex-col gap-3 py-6">
                <p className="text-sm text-muted-foreground">
                  {state.filters.length > 0
                    ? t('noneFiltered', { event: state.name, period: words.in })
                    : t('none', { event: state.name, period: words.in })}
                </p>
                {state.filters.length > 0 && (
                  <div>
                    <Button asChild variant="outline" size="sm">
                      <Link href={href({ filters: [] })}>{t('clearFilters')}</Link>
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>
                    <h2 className="text-base font-semibold">
                      {state.by
                        ? t('chartBy', { property: state.by })
                        : t('chart', { every: data.period.bucket })}
                    </h2>
                  </CardTitle>
                  <p className="text-sm text-muted-foreground">
                    {t('every', { every: data.period.bucket })}
                  </p>
                </CardHeader>
                <CardContent>
                  <MetricSeriesChart
                    lines={lines}
                    unit=""
                    locale={locale}
                    timeZone={data.timeZone}
                    long={data.period.span !== '24h'}
                    labels={{
                      asChart: t('asChart'),
                      asTable: t('asTable'),
                      time: t('time'),
                      title: t('chartTitle', { event: state.name, period: words.in }),
                    }}
                  />
                </CardContent>
              </Card>

              {state.by && (
                <Card className="gap-0 py-0">
                  <CardHeader className="border-b py-4">
                    <CardTitle>
                      <h2 className="flex items-center gap-1 text-base font-semibold">
                        {t('values', { property: state.by })}
                        <InfoTip
                          label={t('valuesInfoLabel')}
                          title={t('values', { property: state.by })}
                        >
                          {t('valuesInfo')}
                        </InfoTip>
                      </h2>
                    </CardTitle>
                  </CardHeader>
                  <Table scrollLabel={t('values', { property: state.by })}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{state.by}</TableHead>
                        <TableHead className="text-right">{t('count')}</TableHead>
                        <TableHead className="text-right">{t('share')}</TableHead>
                        <TableHead className="text-right">{t('people')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {breakdown.values.map((v) => {
                        const by = state.by as string
                        const filter =
                          v.value === null
                            ? { property: by, op: 'missing' as const, value: '' }
                            : { property: by, op: 'is' as const, value: v.value }
                        return (
                          <TableRow key={v.value ?? '\u0000'}>
                            <TableCell className="font-mono text-sm">
                              <Link
                                href={href({ by: null, filters: [...state.filters, filter] })}
                                className="hover:underline"
                                aria-label={t('onlyThis', { value: valueLabel(v.value) })}
                              >
                                {v.value === null ? (
                                  <span className="font-sans text-muted-foreground italic">
                                    {t('missing')}
                                  </span>
                                ) : (
                                  valueLabel(v.value)
                                )}
                              </Link>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {number.format(v.count)}
                            </TableCell>
                            <TableCell className="text-right text-muted-foreground tabular-nums">
                              {percent.format(v.count / breakdown.count)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {number.format(v.people)}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                      {breakdown.other && (
                        <TableRow>
                          <TableCell className="text-sm text-muted-foreground italic">
                            {t('other')}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number.format(breakdown.other.count)}
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground tabular-nums">
                            {percent.format(breakdown.other.count / breakdown.count)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {number.format(breakdown.other.people)}
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
