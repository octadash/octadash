'use client'

import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'

export interface NpsWeekPoint {
  /** ISO date of the Monday the week starts. */
  week: string
  nps: number
  answers: number
}

/**
 * NPS per week, from -100 to 100. Decorative for screen readers: the page
 * has the same numbers in a table right after it.
 */
export function NpsWeekChart({
  points,
  label,
  locale,
}: {
  points: NpsWeekPoint[]
  label: string
  locale: string
}) {
  const config = { nps: { label, color: 'var(--brand)' } } satisfies ChartConfig
  const tick = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return (
    <div aria-hidden>
      <ChartContainer config={config} className="aspect-auto h-44 w-full">
        <LineChart data={points} margin={{ left: 4, right: 8, top: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="week"
            tickLine={false}
            axisLine={false}
            minTickGap={24}
            tickFormatter={(value: string) => tick.format(new Date(value))}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={40}
            domain={[-100, 100]}
            ticks={[-100, -50, 0, 50, 100]}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const week = payload?.[0]?.payload?.week as string | undefined
                  return week ? tick.format(new Date(week)) : ''
                }}
              />
            }
          />
          <Line
            dataKey="nps"
            type="monotone"
            stroke="var(--color-nps)"
            strokeWidth={2}
            dot={{ r: 3 }}
          />
        </LineChart>
      </ChartContainer>
    </div>
  )
}
