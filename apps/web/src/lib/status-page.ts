import type { StatusDay, StatusImpact } from '@octadash/db'

/**
 * The rules of a public status page, apart from the page so they can be
 * tested: what a component says now, the colour of a day, the line at the top.
 */

/** What a component says now. */
export type ComponentState = 'up' | 'down' | 'maintenance' | 'unknown'

/** A day on the bar. `none`: no check that day (not monitored yet, or paused). */
export type DayState = 'up' | 'partial' | 'down' | 'maintenance' | 'none'

/** The line at the top, from best to worst. */
export type OverallState = 'unknown' | 'up' | 'maintenance' | 'degraded' | 'partial' | 'major'

const OVERALL_ORDER: OverallState[] = [
  'unknown',
  'up',
  'maintenance',
  'degraded',
  'partial',
  'major',
]

/** A day with more than this share of failed checks is red; below it, amber. */
export const DOWN_SHARE = 0.1

export function componentState(monitor: {
  status: 'up' | 'down' | 'unknown'
  paused: boolean
  inMaintenance: boolean
}): ComponentState {
  if (monitor.paused) return 'unknown'
  if (monitor.inMaintenance) return 'maintenance'
  return monitor.status
}

export function dayState(day: StatusDay | undefined, maintenance: boolean): DayState {
  if (!day || day.checks === 0) return maintenance ? 'maintenance' : 'none'
  if (day.downs === 0) return 'up'
  return day.downs / day.checks > DOWN_SHARE ? 'down' : 'partial'
}

/** Uptime over the days that had checks, or null with none. Never rounded up to 100. */
export function uptimeShare(days: (StatusDay | undefined)[]) {
  let checks = 0
  let downs = 0
  for (const d of days) {
    if (!d) continue
    checks += d.checks
    downs += d.downs
  }
  if (checks === 0) return null
  return Math.floor(((checks - downs) / checks) * 10_000) / 100
}

const IMPACT_STATE: Record<StatusImpact, OverallState> = {
  minor: 'degraded',
  major: 'partial',
  critical: 'major',
}

/**
 * The worst of what the components say and what the open incidents say: a
 * person who wrote "major outage" is believed even while the checks pass.
 */
export function overallState(states: ComponentState[], openImpacts: StatusImpact[]): OverallState {
  let worst: OverallState = states.length === 0 ? 'unknown' : 'up'
  const raise = (state: OverallState) => {
    if (OVERALL_ORDER.indexOf(state) > OVERALL_ORDER.indexOf(worst)) worst = state
  }
  const down = states.filter((s) => s === 'down').length
  if (down > 0) raise(down === states.length ? 'major' : 'partial')
  if (states.includes('maintenance')) raise('maintenance')
  if (states.length > 0 && states.every((s) => s === 'unknown')) worst = 'unknown'
  for (const impact of openImpacts) raise(IMPACT_STATE[impact])
  return worst
}

/** The last `count` days in a time zone, oldest first, as `2026-12-16`. */
export function lastDays(now: Date, timeZone: string, count: number) {
  const day = (date: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  const days: string[] = []
  // Noon UTC steps a day at a time without falling on a time zone's edge.
  const today = day(now)
  const base = new Date(`${today}T12:00:00Z`).getTime()
  for (let i = count - 1; i >= 0; i--) days.push(day(new Date(base - i * 86_400_000)))
  return days
}

/** Does a window over `[from, to)` touch this day (`2026-12-16`) in this time zone? */
export function touchesDay(day: string, window: { from: Date; to: Date }, timeZone: string) {
  const format = (date: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date)
  const first = format(window.from)
  const last = format(new Date(window.to.getTime() - 1))
  return first <= day && day <= last
}
