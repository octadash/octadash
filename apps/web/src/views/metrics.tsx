import { listMetricAlerts, listOpenIncidents } from '@octadash/db'
import Link from 'next/link'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import { ChartDialog } from '@/components/chart-forms'
import { CopyField } from '@/components/copy-field'
import { InfoTip } from '@/components/info-tip'
import { MetricAlertDialog } from '@/components/metric-alert-dialog'
import { MetricSeriesChart } from '@/components/metric-series-chart'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { OPS_WITH_VALUE } from '@/lib/event-alerts'
import { AGGS_BY_KIND, type MetricsState, metricFormValueOf } from '@/lib/metric-alerts'
import { choiceEntries, type PeriodChoice, setChoice } from '@/lib/period'
import { cn } from '@/lib/utils'
import { services } from '@/server/context'
import { loadMetrics } from '@/server/metrics'
import { LogsTabs } from './logs-tabs'
import { PeriodNav, periodWords } from './period-nav'

const METRICS_DEFAULT = '24h' as const

/** The page's address with some of its state changed; defaults stay out of it. */
export function metricsHref(
  path: string,
  choice: PeriodChoice,
  state: MetricsState,
  change: Partial<MetricsState & { period: PeriodChoice }> = {},
) {
  const params = new URLSearchParams()
  setChoice(params, change.period ?? choice, METRICS_DEFAULT)
  const next = { ...state, ...change }
  if (next.metric) params.set('metric', next.metric)
  if (next.agg) params.set('agg', next.agg)
  if (next.by) params.set('by', next.by)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

/**
 * Metrics of one product: every OpenTelemetry metric it sent in the period,
 * the chart of the one chosen (read as fits its kind, split by an attribute
 * when asked) and the metric alerts that watch it.
 */
export async function MetricsView({
  orgId,
  product,
  choice,
  state,
  canManage,
}: {
  orgId: string
  product: { id: string; name: string; slug: string }
  choice: PeriodChoice
  state: MetricsState
  canManage: boolean
}) {
  const { db, env } = services()
  const [data, alerts, open, t, locale, format] = await Promise.all([
    loadMetrics(orgId, product.id, choice, state),
    listMetricAlerts(db, orgId, product.id),
    listOpenIncidents(db, orgId),
    getTranslations('metricsArea'),
    getLocale(),
    getFormatter(),
  ])
  const c = await getTranslations('charts')
  const path = `/p/${product.slug}/logs/metrics`
  const words = await periodWords(data.period, data.timeZone)
  const now = new Date()
  const crossing = new Map(
    open
      .filter((i) => i.kind === 'metric_alert' && i.project_id === product.id)
      .map((i) => [(i.data as { alertId?: string } | null)?.alertId ?? '', i.id]),
  )
  const names = data.metrics.map((m) => m.name)
  const keys = [...new Set(data.metrics.flatMap((m) => m.keys))]
  const windowLabel = (minutes: number) =>
    minutes < 60 ? t('minutes', { count: minutes }) : t('hours', { count: minutes / 60 })
  const endpoint = `${env.OCTADASH_INGEST_URL.replace(/\/$/, '')}/otlp/v1/metrics`

  const alertsCard = (
    <Card id="alerts" className="scroll-mt-20">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle>
            <h2 className="flex items-center gap-1 font-display text-lg font-semibold">
              {t('alerts.title')}
              <InfoTip label={t('alerts.infoLabel')} title={t('alerts.title')}>
                {t('alerts.info')}
              </InfoTip>
            </h2>
          </CardTitle>
          {canManage && (
            <MetricAlertDialog
              slug={product.slug}
              product={product.name}
              metrics={names}
              keys={keys}
              current={data.current?.name}
            />
          )}
        </div>
        <p className="text-sm text-muted-foreground">{t('alerts.hint')}</p>
      </CardHeader>
      <CardContent>
        {alerts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {canManage ? t('alerts.empty') : t('alerts.emptyMember')}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {alerts.map((alert) => {
              const incident = crossing.get(alert.id)
              const filters = alert.filters.map((f) =>
                [f.property, t(`ops.${f.op}`), OPS_WITH_VALUE.has(f.op) ? f.value : '']
                  .filter(Boolean)
                  .join(' '),
              )
              return (
                <li key={alert.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {alert.name}
                      {alert.projectId === null && (
                        <Badge variant="secondary">{t('alerts.everyProduct')}</Badge>
                      )}
                      {alert.level === 'signal' && (
                        <Badge variant="warn">{t('alerts.signal')}</Badge>
                      )}
                      {!alert.enabled && <Badge variant="outline">{t('alerts.off')}</Badge>}
                      {incident && (
                        <Badge variant="error" asChild>
                          <Link href={`/p/${product.slug}/emergencies/${incident}`}>
                            {t('alerts.crossing')}
                          </Link>
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs break-words text-muted-foreground">
                      {t(`aggs.${alert.agg}`)} <code className="font-mono">{alert.metric}</code>
                      {filters.length > 0 && (
                        <> {t('alerts.where', { filters: filters.join(t('alerts.and')) })}</>
                      )}
                      {alert.groupBy && <> {t('alerts.per', { key: alert.groupBy })}</>}
                      {' · '}
                      {t('alerts.rule', {
                        comparison: alert.comparison,
                        threshold: alert.threshold,
                        window: windowLabel(alert.windowMinutes),
                      })}
                    </span>
                  </div>
                  {canManage && (
                    <MetricAlertDialog
                      slug={product.slug}
                      product={product.name}
                      metrics={names}
                      keys={keys}
                      alert={metricFormValueOf(alert)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )

  const header = (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-3xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('intro', { name: product.name })}{' '}
          {t('kept', { days: env.OCTADASH_METRIC_RETENTION_DAYS })}
        </p>
        <LogsTabs slug={product.slug} current="metrics" />
      </div>
      <PeriodNav
        choice={choice}
        href={(period) => metricsHref(path, choice, state, { period })}
        timeZone={data.timeZone}
        keptDays={env.OCTADASH_METRIC_RETENTION_DAYS}
      />
    </div>
  )

  if (data.metrics.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card>
          <CardHeader>
            <CardTitle>
              <h2 className="font-display text-lg font-semibold">
                {data.anyMetric ? t('emptyPeriod.title') : t('empty.title')}
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {data.anyMetric ? (
              <p className="text-sm text-muted-foreground">
                {t('emptyPeriod.body', { period: words.in })}
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{t('empty.body')}</p>
                <CopyField
                  value={endpoint}
                  label={t('empty.endpoint')}
                  copyLabel={t('copy')}
                  copiedLabel={t('copied')}
                />
                <p className="text-sm text-muted-foreground">{t('empty.key')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/p/${product.slug}/logs/setup`}>{t('empty.setUp')}</Link>
                  </Button>
                  <Button asChild variant="ghost" size="sm">
                    <a href="https://docs.octadash.com/send-data/logs#metrics">{t('empty.docs')}</a>
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
        {alertsCard}
      </div>
    )
  }

  const current = data.current
  const lines = (() => {
    const groups = new Map<string, { at: string; value: number }[]>()
    for (const p of data.points) {
      const label = data.by ? p.group || t('noValue') : (current?.name ?? '')
      const list = groups.get(label) ?? []
      list.push({ at: p.at.toISOString(), value: p.value })
      groups.set(label, list)
    }
    return [...groups].map(([label, points]) => ({ label, points }))
  })()

  return (
    <div className="flex flex-col gap-6">
      {header}
      <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>
              <h2 className="text-sm font-semibold">{t('list', { count: data.metrics.length })}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex max-h-[32rem] flex-col gap-1 overflow-y-auto">
              {data.metrics.map((m) => (
                <li key={m.name}>
                  <Link
                    href={metricsHref(path, choice, state, { metric: m.name, agg: null, by: null })}
                    aria-current={m.name === current?.name ? 'true' : undefined}
                    className={cn(
                      'flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-sm hover:bg-secondary',
                      m.name === current?.name && 'bg-secondary',
                    )}
                  >
                    <span className="truncate font-mono text-xs">{m.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {t(`kinds.${m.kind}`)}
                      {m.unit && m.unit !== '1' ? ` · ${m.unit}` : ''} ·{' '}
                      {format.relativeTime(m.last, now)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
          {current && data.agg && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                    <span className="font-mono">{current.name}</span>
                    <Badge variant="secondary">{t(`kinds.${current.kind}`)}</Badge>
                  </h2>
                </CardTitle>
                <CardAction>
                  <ChartDialog
                    chart={{
                      slug: product.slug,
                      name: current.name,
                      source: 'metric',
                      subject: current.name,
                      measure: data.agg,
                      property: null,
                      filters: [],
                      by: data.by,
                      display: 'line',
                      period: choice.id === 'custom' ? '24h' : choice.id,
                      onOverview: false,
                      onTv: false,
                    }}
                    measures={AGGS_BY_KIND[current.kind]}
                    properties={[]}
                    summary={[current.name, data.by ? c('by', { by: data.by }) : '']
                      .filter(Boolean)
                      .join(' ')}
                  />
                </CardAction>
                <p className="text-sm text-muted-foreground">
                  {/* The app's description may lack the full stop the sentence after it needs. */}
                  {current.description
                    ? current.description.replace(/([^.!?])\s*$/, '$1.')
                    : t(`kindHint.${current.kind}`)}
                  {current.services.length > 0 &&
                    ` ${t('services', { services: current.services.join(', ') })}`}
                </p>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <form method="get" action={path} className="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="metric" value={current.name} />
                  {choiceEntries(choice, METRICS_DEFAULT).map(([name, value]) => (
                    <input key={name} type="hidden" name={name} value={value} />
                  ))}
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="metric-agg" className="flex items-center gap-1">
                      {t('agg')}
                    </Label>
                    <NativeSelect id="metric-agg" name="agg" defaultValue={data.agg}>
                      {AGGS_BY_KIND[current.kind].map((a) => (
                        <NativeSelectOption key={a} value={a}>
                          {t(`aggs.${a}`)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="metric-by">{t('by')}</Label>
                    <NativeSelect id="metric-by" name="by" defaultValue={data.by ?? ''}>
                      <NativeSelectOption value="">{t('byNone')}</NativeSelectOption>
                      {current.services.length > 1 && (
                        <NativeSelectOption value="service">service</NativeSelectOption>
                      )}
                      {current.keys.map((k) => (
                        <NativeSelectOption key={k} value={k}>
                          {k}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <Button type="submit" variant="outline" size="sm">
                    {t('show')}
                  </Button>
                  <InfoTip label={t('aggInfoLabel')} title={t('agg')}>
                    {t(`aggInfo.${current.kind}`)}
                  </InfoTip>
                </form>
                {lines.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noPoints')}</p>
                ) : (
                  <MetricSeriesChart
                    lines={lines}
                    unit={current.unit}
                    locale={locale}
                    timeZone={data.timeZone}
                    long={data.period.span !== '24h'}
                    labels={{
                      asChart: t('asChart'),
                      asTable: t('asTable'),
                      time: t('time'),
                      title: t('chartTitle', { metric: current.name, period: words.in }),
                    }}
                  />
                )}
                <p className="text-xs text-muted-foreground">
                  {t('step', { step: windowLabel(Math.round(data.step / 60)) })}
                </p>
              </CardContent>
            </Card>
          )}
          {alertsCard}
        </div>
      </div>
    </div>
  )
}
