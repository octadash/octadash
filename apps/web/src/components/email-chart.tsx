'use client'

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'

export interface EmailChartPoint {
  /** ISO time of the bucket start. */
  at: string
  delivered: number
  problems: number
}

/**
 * Deliveries and problems (bounces, complaints, failures) per hour or day,
 * stacked. Decorative for screen readers: the page has the same numbers in a
 * table.
 */
export function EmailChart({
  points,
  labels,
  locale,
  timeZone,
  span,
}: {
  points: EmailChartPoint[]
  labels: { delivered: string; problems: string }
  locale: string
  timeZone: string
  span: '24h' | '7d' | '30d'
}) {
  const config = {
    delivered: { label: labels.delivered, color: 'var(--brand)' },
    problems: { label: labels.problems, color: 'var(--color-error)' },
  } satisfies ChartConfig
  const tick = new Intl.DateTimeFormat(
    locale,
    span === '24h'
      ? { hour: 'numeric', timeZone }
      : span === '7d'
        ? { weekday: 'short', day: 'numeric', timeZone }
        : { day: 'numeric', month: 'short', timeZone },
  )
  return (
    <div aria-hidden>
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        <BarChart data={points} margin={{ left: 4, right: 8, top: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="at"
            tickLine={false}
            axisLine={false}
            minTickGap={24}
            tickFormatter={(value: string) => tick.format(new Date(value))}
          />
          <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const at = payload?.[0]?.payload?.at as string | undefined
                  return at ? tick.format(new Date(at)) : ''
                }}
              />
            }
          />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="delivered" stackId="a" fill="var(--color-delivered)" />
          <Bar dataKey="problems" stackId="a" fill="var(--color-problems)" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}
