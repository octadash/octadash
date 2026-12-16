'use client'

import { useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from 'recharts'
import { Button } from '@/components/ui/button'
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'

/** Line colours, the brand first; the table carries the same numbers for anyone who cannot tell them apart. */
const COLORS = [
  'var(--brand)',
  '#4f9dde',
  '#3dd68c',
  '#f5b544',
  '#a78bfa',
  '#2dd4bf',
  '#fb923c',
  '#94a3b8',
  '#f472b6',
  '#60a5fa',
]

export interface MetricLine {
  /** The group's value, or the metric's name without a group. */
  label: string
  points: { at: string; value: number }[]
}

/**
 * One metric over time: a line per group (each queue, each host), at most 10.
 * "Show as a table" lists the same numbers, for screen readers and anyone who
 * prefers them.
 */
export function MetricSeriesChart({
  lines,
  unit,
  locale,
  timeZone,
  long,
  labels,
  kind = 'line',
  stacked = false,
  compact = false,
}: {
  lines: MetricLine[]
  unit: string
  locale: string
  timeZone: string
  /** More than a day: the axis shows dates. */
  long: boolean
  labels: { asChart: string; asTable: string; time: string; title: string }
  /** Bars instead of lines (a saved chart can ask for either). */
  kind?: 'line' | 'bar'
  /** Bars of each time stacked: for counts and sums, whose parts add up. */
  stacked?: boolean
  /** A shorter chart, for a grid of them. */
  compact?: boolean
}) {
  const [table, setTable] = useState(false)
  const keys = lines.map((_, i) => `s${i}`)
  const config = Object.fromEntries(
    lines.map((line, i) => [keys[i], { label: line.label, color: COLORS[i % COLORS.length] }]),
  ) satisfies ChartConfig
  const times = [...new Set(lines.flatMap((l) => l.points.map((p) => p.at)))].sort()
  const data = times.map((at) => {
    const row: Record<string, string | number | null> = { at }
    lines.forEach((line, i) => {
      row[keys[i] as string] = line.points.find((p) => p.at === at)?.value ?? null
    })
    return row
  })
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 })
  const tick = new Intl.DateTimeFormat(
    locale,
    long
      ? { day: 'numeric', month: 'short', timeZone }
      : { hour: 'numeric', minute: '2-digit', timeZone },
  )
  const full = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
  const withUnit = (v: number) =>
    unit && unit !== '1' ? `${number.format(v)} ${unit}` : number.format(v)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setTable((v) => !v)}>
          {table ? labels.asChart : labels.asTable}
        </Button>
      </div>
      {table ? (
        <div className="max-h-96 overflow-auto">
          <Table>
            <caption className="sr-only">{labels.title}</caption>
            <TableHeader>
              <TableRow>
                <TableHead>{labels.time}</TableHead>
                {lines.map((line) => (
                  <TableHead key={line.label} className="text-right">
                    {line.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((row) => (
                <TableRow key={String(row.at)}>
                  <TableCell>{full.format(new Date(String(row.at)))}</TableCell>
                  {keys.map((k) => (
                    <TableCell key={k} className="text-right tabular-nums">
                      {typeof row[k] === 'number' ? withUnit(row[k] as number) : '·'}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <ChartContainer
          config={config}
          className={cn('aspect-auto w-full', compact ? 'h-48' : 'h-72')}
          aria-hidden
        >
          <ComposedChart
            accessibilityLayer={false}
            data={data}
            margin={{ left: 0, right: 8, top: 8, bottom: 0 }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="at"
              tickLine={false}
              axisLine={false}
              minTickGap={32}
              tickFormatter={(value: string) => tick.format(new Date(value))}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(value: number) => number.format(value)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(value) => full.format(new Date(String(value)))}
                />
              }
            />
            {keys.map((k, i) =>
              kind === 'bar' ? (
                <Bar
                  key={k}
                  dataKey={k}
                  fill={`var(--color-${k})`}
                  stackId={stacked ? 'all' : undefined}
                  radius={stacked && i < keys.length - 1 ? 0 : [3, 3, 0, 0]}
                  isAnimationActive={false}
                />
              ) : (
                <Line
                  key={k}
                  dataKey={k}
                  type="monotone"
                  stroke={`var(--color-${k})`}
                  dot={false}
                  strokeWidth={2}
                  connectNulls
                  isAnimationActive={false}
                />
              ),
            )}
          </ComposedChart>
        </ChartContainer>
      )}
      {lines.length > 1 && (
        <ul className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {lines.map((line, i) => (
            <li key={line.label} className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="size-2.5 rounded-sm"
                style={{ background: COLORS[i % COLORS.length] }}
              />
              {line.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
