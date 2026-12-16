'use client'

import { type ChartMark, type ChartPoint, OverviewChart } from '@/components/overview-chart'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export interface Metric {
  id: string
  label: string
  /** How a value reads in the table: "1,234" or "320 ms". */
  unit: 'count' | 'ms'
  /** Values are amounts in this currency (major units), for the table. */
  currency?: string
  points: ChartPoint[]
}

export interface MetricChartLabels {
  current: string
  previous: string
  emergency: string
  /** The legend and table word for a deploy mark; needed when marks hold deploys. */
  deploy?: string
  /** The legend and table word for a note; needed when marks hold notes. */
  note?: string
  /** The table column that lists the marks of each row. */
  marks?: string
  asTable: string
  time: string
}

/**
 * The big chart of the Overview, the product page and the areas: one tab per
 * metric, the previous period dashed, emergency and deploy marks, and "Show as
 * a table" with the same numbers and marks for screen readers and anyone who
 * prefers them.
 */
export function MetricChart({
  metrics,
  marks,
  labels,
  locale,
  timeZone,
  bucket,
  span,
}: {
  metrics: Metric[]
  marks: ChartMark[]
  labels: MetricChartLabels
  locale: string
  timeZone: string
  bucket: 'hour' | 'day'
  span: '24h' | '7d' | '30d'
}) {
  const number = new Intl.NumberFormat(locale)
  const dateTime = new Intl.DateTimeFormat(
    locale,
    span === '24h'
      ? { timeStyle: 'short', timeZone }
      : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone },
  )
  const format = (metric: Metric, value: number | null) =>
    value === null
      ? '–'
      : metric.currency
        ? new Intl.NumberFormat(locale, { style: 'currency', currency: metric.currency }).format(
            value,
          )
        : metric.unit === 'ms'
          ? `${number.format(value)} ms`
          : number.format(value)
  const first = metrics[0]
  if (!first) return null
  const deploys = marks.filter((m) => m.kind === 'deploy')
  const notes = marks.filter((m) => m.kind === 'note')
  const emergencies = marks.filter((m) => m.kind !== 'deploy' && m.kind !== 'note')
  // The marks of each row of the table: those at or after its start and before the next.
  const marksIn = (metric: Metric, i: number) => {
    const from = new Date(metric.points[i]?.at ?? 0).getTime()
    const next = metric.points[i + 1]
    const to = next ? new Date(next.at).getTime() : Number.POSITIVE_INFINITY
    return marks
      .filter((m) => {
        const at = new Date(m.at).getTime()
        return at >= from && at < to
      })
      .map(
        (m) =>
          `${m.kind === 'deploy' ? (labels.deploy ?? '') : m.kind === 'note' ? (labels.note ?? '') : labels.emergency}: ${m.label}`,
      )
      .join('; ')
  }

  const body = (metric: Metric) => (
    <div className="flex flex-col gap-3">
      <OverviewChart
        points={metric.points}
        marks={marks}
        labels={{ current: labels.current, previous: labels.previous, title: metric.label }}
        locale={locale}
        timeZone={timeZone}
        bucket={bucket}
        span={span}
      />
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          {labels.asTable}
        </summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{labels.time}</TableHead>
                <TableHead className="text-right">{labels.current}</TableHead>
                <TableHead className="text-right">{labels.previous}</TableHead>
                {marks.length > 0 && <TableHead>{labels.marks ?? ''}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {metric.points.map((p, i) => (
                <TableRow key={p.at}>
                  <TableCell>{dateTime.format(new Date(p.at))}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {format(metric, p.current)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {format(metric, p.previous)}
                  </TableCell>
                  {marks.length > 0 && (
                    <TableCell className="whitespace-normal">{marksIn(metric, i)}</TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  )

  const legend = (
    <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
      <li className="flex items-center gap-2">
        <span aria-hidden className="h-0.5 w-4 bg-brand" />
        {labels.current}
      </li>
      <li className="flex items-center gap-2">
        <span aria-hidden className="h-0 w-4 border-t border-dashed border-muted-foreground" />
        {labels.previous}
      </li>
      {emergencies.length > 0 && (
        <li className="flex items-center gap-2">
          <span aria-hidden className="h-3 w-0 border-l border-dashed border-error" />
          {labels.emergency}
        </li>
      )}
      {notes.length > 0 && labels.note && (
        <li className="flex items-center gap-2">
          <span aria-hidden className="h-3 w-0 border-l-2 border-dotted border-brand" />
          {labels.note}
        </li>
      )}
      {deploys.length > 0 && labels.deploy && (
        <li className="flex items-center gap-2">
          <span aria-hidden className="h-3 w-0 border-l-2 border-foreground/55" />
          {labels.deploy}
        </li>
      )}
    </ul>
  )

  if (metrics.length === 1) {
    return (
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{first.label}</h2>
          {legend}
        </CardHeader>
        <CardContent>{body(first)}</CardContent>
      </Card>
    )
  }
  return (
    <Card>
      <Tabs defaultValue={first.id} className="gap-4">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            {metrics.map((m) => (
              <TabsTrigger key={m.id} value={m.id}>
                {m.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {legend}
        </CardHeader>
        <CardContent>
          {metrics.map((m) => (
            <TabsContent key={m.id} value={m.id}>
              {body(m)}
            </TabsContent>
          ))}
        </CardContent>
      </Tabs>
    </Card>
  )
}
