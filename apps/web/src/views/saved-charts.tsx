import type { SavedChart } from '@octadash/db'
import { ExternalLinkIcon } from 'lucide-react'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { ChartDialog, MoveChart } from '@/components/chart-forms'
import { MetricSeriesChart } from '@/components/metric-series-chart'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { OPS_WITH_VALUE } from '@/lib/event-alerts'
import { AGGS_BY_KIND } from '@/lib/metric-alerts'
import { usageEventHref } from '@/lib/usage-event'
import type { ChartData } from '@/server/charts'

type T = Awaited<ReturnType<typeof getTranslations>>

/** What a chart reads, in words: "purchase where plan is pro · by country". */
export function chartSummary(
  chart: Pick<SavedChart, 'subject' | 'filters' | 'by'>,
  t: T,
  ops: T,
): string {
  const filters = chart.filters
    .map((f) =>
      [f.property, ops(`ops.${f.op}`), OPS_WITH_VALUE.has(f.op) ? f.value : '']
        .filter(Boolean)
        .join(' '),
    )
    .join(t('and'))
  return [
    chart.subject,
    filters ? t('where', { filters }) : '',
    chart.by ? t('by', { by: chart.by }) : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** The page a chart was made from, with the same reading. */
export function chartSourceHref(chart: SavedChart, slug: string): string {
  if (chart.source === 'event') {
    return usageEventHref(
      `/p/${slug}/usage/event`,
      {
        period: { id: chart.period },
        source: null,
        name: chart.subject,
        by: chart.by,
        filters: chart.filters,
      },
      {},
    )
  }
  const params = new URLSearchParams({ metric: chart.subject, agg: chart.measure })
  if (chart.by) params.set('by', chart.by)
  if (chart.period !== '24h') params.set('period', chart.period)
  return `/p/${slug}/logs/metrics?${params.toString()}`
}

/** The measures a chart may switch to: an event's three, or the readings of the metric's kind. */
export function measuresOf(chart: Pick<SavedChart, 'source' | 'measure'>): string[] {
  if (chart.source === 'event') return ['count', 'people', 'sum']
  const kind = Object.values(AGGS_BY_KIND).find((list) =>
    (list as string[]).includes(chart.measure),
  )
  return kind ?? [chart.measure]
}

/**
 * Saved charts as a grid of cards: the name, what it reads and over which
 * period, then the line, bars or number. With `editable`, each card has its
 * edit and move buttons (hidden for viewers); with several products, each
 * says whose it is.
 */
export async function SavedCharts({
  charts,
  products,
  several,
  editable = true,
  big = false,
}: {
  charts: ChartData[]
  products: Map<string, { slug: string; name: string }>
  several: boolean
  editable?: boolean
  /** The TV: larger numbers, nothing to press. */
  big?: boolean
}) {
  const [t, ops, locale] = await Promise.all([
    getTranslations('charts'),
    getTranslations('eventAlerts'),
    getLocale(),
  ])
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const byProduct = new Map<string, number>()
  for (const c of charts)
    byProduct.set(c.chart.projectId, (byProduct.get(c.chart.projectId) ?? 0) + 1)
  const seen = new Map<string, number>()
  return (
    <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {charts.map((data) => {
        const { chart } = data
        const product = products.get(chart.projectId)
        if (!product) return null
        const index = seen.get(chart.projectId) ?? 0
        seen.set(chart.projectId, index + 1)
        const count = byProduct.get(chart.projectId) ?? 1
        const summary = chartSummary(chart, t, ops)
        const measure =
          chart.measure === 'sum' && chart.property
            ? t('sumOf', { property: chart.property })
            : t(`measures.${chart.measure}`)
        const lines = data.lines.map((l) => ({
          label: l.other
            ? t('other')
            : l.value === undefined
              ? chart.subject
              : l.value === null
                ? t('missing')
                : l.value || t('empty'),
          points: l.points,
        }))
        const total =
          data.total === null
            ? '–'
            : data.unit && data.unit !== '1'
              ? `${number.format(data.total)} ${data.unit}`
              : number.format(data.total)
        return (
          <li key={chart.id}>
            <Card className="h-full gap-3">
              <CardHeader className="gap-1">
                <div className="flex items-start gap-1">
                  <CardTitle className="min-w-0 flex-1 text-base">
                    {chart.name}
                    {several && (
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        {product.name}
                      </span>
                    )}
                  </CardTitle>
                  {editable && !big && (
                    <div className="-mt-1 flex shrink-0 items-center">
                      <MoveChart
                        slug={product.slug}
                        id={chart.id}
                        name={chart.name}
                        first={index === 0}
                        last={index === count - 1}
                      />
                      <ChartDialog
                        chart={{ ...chart, slug: product.slug }}
                        measures={measuresOf(chart)}
                        properties={[]}
                        summary={summary}
                      />
                    </div>
                  )}
                </div>
                <CardDescription className="flex flex-wrap items-center gap-x-1">
                  <span>
                    {measure} · {t(`periods.${chart.period}`)}
                  </span>
                  {!big && (
                    <Link
                      href={chartSourceHref(chart, product.slug)}
                      className="inline-flex items-center gap-1 font-mono text-xs underline-offset-2 hover:underline"
                    >
                      {summary}
                      <ExternalLinkIcon aria-hidden className="size-3" />
                      <span className="sr-only">{t('open')}</span>
                    </Link>
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!data.complete ? (
                  <p className="text-sm text-muted-foreground">{t('failed')}</p>
                ) : chart.display === 'number' ? (
                  <p
                    className={
                      big
                        ? 'font-display text-6xl font-semibold tabular-nums'
                        : 'font-display text-4xl font-semibold tabular-nums'
                    }
                  >
                    {total}
                  </p>
                ) : lines.every((l) => l.points.every((p) => p.value === 0)) ? (
                  <p className="text-sm text-muted-foreground">{t('nothing')}</p>
                ) : (
                  <MetricSeriesChart
                    lines={lines}
                    unit={data.unit}
                    locale={locale}
                    timeZone={data.timeZone}
                    long={data.period.span !== '24h'}
                    kind={chart.display === 'bar' ? 'bar' : 'line'}
                    stacked={chart.source === 'event' && chart.measure !== 'people'}
                    compact
                    labels={{
                      asChart: t('asChart'),
                      asTable: t('asTable'),
                      time: t('time'),
                      title: chart.name,
                    }}
                  />
                )}
              </CardContent>
            </Card>
          </li>
        )
      })}
    </ul>
  )
}
