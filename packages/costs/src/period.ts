import type { Bucket } from '@octadash/db'

/**
 * The period of every page, chosen the same way everywhere: Today, the last
 * 24 hours, 7 days or 30 days, or any range of days (Custom). Only two pages
 * differ, and only through PERIOD_LISTS, so no page makes up its own list:
 * Costs adds This month, because a budget is monthly, and leaves out 24 hours,
 * because costs come by the day; the store pages (App Store, Google Play) also
 * leave out Today, because the stores send their days 1 to 7 days late. The choice lives in the address (`?period=7d`, or
 * `?from=2026-11-01&to=2026-11-15` for a range), so a link keeps it, and the
 * menu, the product picker and the links between areas carry it along.
 */

export const PRESETS = ['today', '24h', '7d', '30d'] as const
export type Preset = (typeof PRESETS)[number] | 'month'

/**
 * A range is a first and last day in the organisation's time zone, both
 * included. `chosen` is a preset a person picked, not the page's default: it
 * stays in the address even when it is the default here, because it is not the
 * default of the next page (30 days in Traffic, 24 hours in Errors).
 */
export type PeriodChoice =
  { id: Preset; chosen?: true } | { id: 'custom'; from: string; to: string }

/** The Overview and the product page open on the last 24 hours. */
export const OVERVIEW_DEFAULT: Preset = '24h'

/**
 * The only lists of presets a page can offer, in order. A new list is a
 * decision for the owner, written in docs/decisions-log.md.
 */
export const PERIOD_LISTS = {
  standard: PRESETS,
  costs: ['today', '7d', '30d', 'month'],
  stores: ['7d', '30d', 'month'],
} as const satisfies Record<string, readonly Preset[]>
export type PeriodList = keyof typeof PERIOD_LISTS

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** The longest range a page reads: two years and a month, the longest data is kept. */
const MAX_DAYS = 760

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

/** "2026-11-28" that is a real day. */
export function isDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const t = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value
}

/**
 * The period in the address: a range (`from` and `to`, in either order), a
 * preset the page offers, or the page's own default.
 */
export function parseChoice(
  search: Record<string, string | string[] | undefined>,
  fallback: Preset,
  list: PeriodList = 'standard',
): PeriodChoice {
  const from = one(search.from)
  const to = one(search.to)
  if (isDay(from) && isDay(to)) {
    return from <= to ? { id: 'custom', from, to } : { id: 'custom', from: to, to: from }
  }
  const period = one(search.period)
  const picked = (PERIOD_LISTS[list] as readonly Preset[]).find((p) => p === period)
  return picked ? { id: picked, chosen: true } : { id: fallback }
}

/** Puts a choice in an address; the page's default stays out of it, unless a person picked it. */
export function setChoice(params: URLSearchParams, choice: PeriodChoice, fallback: Preset): void {
  if (choice.id === 'custom') {
    params.set('from', choice.from)
    params.set('to', choice.to)
  } else if (choice.chosen || choice.id !== fallback) {
    params.set('period', choice.id)
  }
}

/** The address parameters of a choice: `[['period', '7d']]`, `[['from', …], ['to', …]]`, or none for a default nobody picked. */
export function choiceEntries(choice: PeriodChoice, fallback: Preset): [string, string][] {
  const params = new URLSearchParams()
  setChoice(params, choice, fallback)
  return [...params.entries()]
}

/** A page's address with a choice and nothing else. */
export function periodHref(path: string, choice: PeriodChoice, fallback: Preset): string {
  const params = new URLSearchParams()
  setChoice(params, choice, fallback)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

export function sameChoice(a: PeriodChoice, b: PeriodChoice): boolean {
  if (a.id !== b.id) return false
  if (a.id === 'custom' && b.id === 'custom') return a.from === b.from && a.to === b.to
  return true
}

/** Midnight of `now`'s day in a time zone, as an instant. */
export function startOfDay(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(now)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const since = ((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000
  return new Date(Math.floor((now.getTime() - since) / 1000) * 1000)
}

/** "2026-11-28": the day of an instant in a time zone. */
export function dayIn(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const plusDays = (day: string, n: number) => iso(Date.parse(`${day}T00:00:00Z`) + n * DAY)
/** Midnight at the start of a day in a time zone. */
export const dayStart = (day: string, timeZone: string) =>
  startOfDay(new Date(`${day}T12:00:00Z`), timeZone)

export interface Range {
  choice: PeriodChoice
  from: Date
  to: Date
  /** The same length right before; Today compares with yesterday until this hour, This month with the same days of last month. */
  previous: { from: Date; to: Date }
  /** The days covered, in the organisation's time zone, both included. */
  days: { from: string; to: string; count: number }
  previousDays: { from: string; to: string }
  /** Buckets of a big chart: hours up to about a week, days after. */
  chart: Bucket
  /** Buckets of small bars and sparklines: hours for a day or two, days after. */
  row: Bucket
  /** How the axis reads: hours of one day, days of a week, or dates. */
  span: '24h' | '7d' | '30d'
}

/** The instants of a choice, ending now (or at the end of its last day). */
export function resolveChoice(choice: PeriodChoice, now: Date, timeZone: string): Range {
  const today = dayIn(now, timeZone)
  let from: Date
  let to = now
  let previous: { from: Date; to: Date }
  switch (choice.id) {
    case 'today': {
      from = startOfDay(now, timeZone)
      const yesterday = dayStart(plusDays(today, -1), timeZone)
      previous = {
        from: yesterday,
        to: new Date(yesterday.getTime() + (now.getTime() - from.getTime())),
      }
      break
    }
    case 'month': {
      const first = `${today.slice(0, 7)}-01`
      from = dayStart(first, timeZone)
      const [y, m] = today.split('-').map(Number) as [number, number]
      const lastFirst = iso(Date.UTC(y, m - 2, 1))
      const before = dayStart(lastFirst, timeZone)
      previous = {
        from: before,
        to: new Date(Math.min(from.getTime(), before.getTime() + (now.getTime() - from.getTime()))),
      }
      break
    }
    case 'custom': {
      const last = choice.to > today ? today : choice.to
      const lowest = plusDays(last, -(MAX_DAYS - 1))
      const first = choice.from < lowest ? lowest : choice.from > last ? last : choice.from
      from = dayStart(first, timeZone)
      const end = dayStart(plusDays(last, 1), timeZone)
      to = end.getTime() < now.getTime() ? end : now
      const length = end.getTime() - from.getTime()
      previous = { from: new Date(from.getTime() - length), to: from }
      break
    }
    default: {
      const length = choice.id === '24h' ? DAY : choice.id === '7d' ? 7 * DAY : 30 * DAY
      from = new Date(now.getTime() - length)
      previous = { from: new Date(from.getTime() - length), to: from }
    }
  }
  const length = to.getTime() - from.getTime()
  const lastDay = dayIn(new Date(to.getTime() - 1), timeZone)
  const firstDay = dayIn(from, timeZone)
  const count =
    Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${firstDay}T00:00:00Z`)) / DAY) + 1
  return {
    choice,
    from,
    to,
    previous,
    days: { from: firstDay, to: lastDay, count },
    previousDays: {
      from: dayIn(previous.from, timeZone),
      to: dayIn(new Date(Math.max(previous.from.getTime(), previous.to.getTime() - 1)), timeZone),
    },
    chart: length > 8 * DAY ? 'day' : 'hour',
    row: length > 2 * DAY ? 'day' : 'hour',
    span: length > 8 * DAY ? '30d' : length > 2 * DAY ? '7d' : '24h',
  }
}

/**
 * Change from the previous period, as a whole percent: +11, −35. Null when
 * there is nothing to compare with (the previous period had none).
 */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null
  return Math.round(((current - previous) / previous) * 100)
}
