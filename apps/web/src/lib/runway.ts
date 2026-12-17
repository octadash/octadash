/**
 * Break-even, burn and runway, worked out from the Result page's months.
 * Amounts in minor units of the organization's currency, per month.
 */

/** Closed months averaged: enough to smooth one odd month, recent enough to be today's pace. */
export const BASE_MONTHS = 3

export interface MonthResult {
  /** "2026-11". */
  month: string
  gross: number
  /** Gateway fees and tax. */
  deductions: number
  costs: number
  result: number
}

export interface Pace {
  /** The closed months averaged, oldest first. */
  months: string[]
  /** Averages per month. */
  gross: number
  deductions: number
  costs: number
  result: number
  /** What goes out each month beyond what comes in; null when the result is not negative. */
  burn: number | null
  /**
   * Revenue a month where the result is zero, at today's costs and the same
   * share of fees and tax; null when fees and tax take everything.
   */
  breakEven: number | null
  /** How much more revenue a month that takes; 0 once there. */
  gap: number | null
}

/** "2026-11" plus `n` months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const index = y * 12 + (m - 1) + n
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

/**
 * The pace of the last closed months up to `month` (the current month, still
 * open, is left out). null without a closed month.
 */
export function paceOf(series: MonthResult[], month: string, current: string): Pace | null {
  const closed = series
    .filter((m) => m.month <= month && m.month < current)
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-BASE_MONTHS)
  if (closed.length === 0) return null
  const avg = (pick: (m: MonthResult) => number) =>
    Math.round(closed.reduce((s, m) => s + pick(m), 0) / closed.length)
  const gross = avg((m) => m.gross)
  const deductions = avg((m) => m.deductions)
  const costs = avg((m) => m.costs)
  const result = avg((m) => m.result)
  const share = gross > 0 ? deductions / gross : 0
  const breakEven = share >= 1 ? null : Math.round(costs / (1 - share))
  return {
    months: closed.map((m) => m.month),
    gross,
    deductions,
    costs,
    result,
    burn: result < 0 ? -result : null,
    breakEven,
    gap: breakEven === null ? null : Math.max(0, breakEven - gross),
  }
}

export interface Runway {
  /** Months the cash lasts at this burn. */
  months: number
  /** The month it runs out, counted from the day the cash was typed. */
  until: string
}

/** How long `cash` lasts at `burn` a month; null when nothing burns. */
export function runwayOf(cash: number, onDay: string, burn: number | null): Runway | null {
  if (burn === null || burn <= 0) return null
  const months = cash / burn
  return { months, until: addMonths(onDay.slice(0, 7), Math.floor(months)) }
}
