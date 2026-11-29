'use client'

import { cn } from 'cn'
import { CalendarIcon } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { DateRange } from 'react-day-picker'
import { enUS, ptBR } from 'react-day-picker/locale'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export interface PeriodPickerProps {
  label: string
  presets: { id: string; label: string; href: string; current: boolean }[]
  custom: {
    /** The chosen range, when it is the period now. */
    current: { from: string; to: string } | null
    /** What the button says when a range is chosen: "1–15 Nov". */
    currentLabel: string | null
    /** The page's address with `__FROM__` and `__TO__` where the days go. */
    hrefTemplate: string
    /** The oldest day still kept, when the page knows it. */
    minDay: string | null
    /** Today, in the organisation's time zone. */
    maxDay: string
    locale: string
    labels: {
      button: string
      title: string
      hint: string
      apply: string
      cancel: string
      kept: string | null
    }
  }
}

const toDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return new Date(y, m - 1, d)
}
const toDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const TAB =
  'rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const CURRENT = 'bg-secondary font-medium text-foreground'

/**
 * The period of a page: its presets as links, and Custom, a calendar where
 * the person picks a first and a last day. Every page uses this one.
 */
export function PeriodPicker({ label, presets, custom }: PeriodPickerProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [range, setRange] = useState<DateRange | undefined>(
    custom.current
      ? { from: toDate(custom.current.from), to: toDate(custom.current.to) }
      : undefined,
  )
  const max = toDate(custom.maxDay)
  const min = custom.minDay ? toDate(custom.minDay) : undefined
  const apply = () => {
    if (!range?.from) return
    const from = toDay(range.from)
    const to = toDay(range.to ?? range.from)
    setOpen(false)
    router.push(custom.hrefTemplate.replace('__FROM__', from).replace('__TO__', to))
  }
  const active = custom.current !== null

  return (
    <nav aria-label={label} className="flex flex-wrap rounded-lg border border-border p-0.5">
      {presets.map((p) => (
        <Link
          key={p.id}
          href={p.href}
          aria-current={p.current ? 'true' : undefined}
          className={cn(TAB, p.current && CURRENT)}
        >
          {p.label}
        </Link>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-current={active ? 'true' : undefined}
            className={cn(TAB, 'inline-flex items-center gap-1.5', active && CURRENT)}
          >
            <CalendarIcon aria-hidden className="size-3.5" />
            {active && custom.currentLabel ? custom.currentLabel : custom.labels.button}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <div className="border-b border-border px-4 py-3">
            <p className="text-sm font-medium">{custom.labels.title}</p>
            <p className="text-xs text-muted-foreground">{custom.labels.hint}</p>
          </div>
          <Calendar
            mode="range"
            selected={range}
            onSelect={setRange}
            numberOfMonths={2}
            defaultMonth={range?.from ?? new Date(max.getFullYear(), max.getMonth() - 1, 1)}
            endMonth={max}
            startMonth={min}
            disabled={min ? [{ after: max }, { before: min }] : { after: max }}
            locale={custom.locale.startsWith('pt') ? ptBR : enUS}
          />
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
            {custom.labels.kept && (
              <p className="mr-auto max-w-72 text-xs text-muted-foreground">{custom.labels.kept}</p>
            )}
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {custom.labels.cancel}
            </Button>
            <Button size="sm" onClick={apply} disabled={!range?.from}>
              {custom.labels.apply}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </nav>
  )
}
