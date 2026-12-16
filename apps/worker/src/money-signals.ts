/**
 * The judgments of the cross diagnoses about money: "Visits but no charges",
 * "Cancellations after errors" and "AI cost growing faster than revenue".
 * Pure, so they are tested without databases; `alerts.ts` reads the numbers.
 * Every one of them says what may be happening, never what is.
 */

/** The hours "Visits but no charges" reads: 1 to 48. */
export function chargeSpan(params: Record<string, number>) {
  return Math.min(48, Math.max(1, Math.round(params.quiet ?? CHARGE_SPAN_DEFAULT)))
}

export const CHARGE_SPAN_DEFAULT = 12

/**
 * True when a product had no charge at all in its span while page views kept
 * at least `traffic` percent of the same hours on the 7 days before, and at
 * least `usual` charges were expected in them.
 */
export function quietCharges(
  row: { charges: number; views: number; chargesBefore: number; viewsBefore: number },
  params: Record<string, number>,
): { quiet: boolean; expected: number; usualViews: number } {
  const expected = row.chargesBefore / 7
  const usualViews = row.viewsBefore / 7
  const quiet =
    row.charges === 0 &&
    expected >= (params.usual ?? 5) &&
    usualViews > 0 &&
    row.views >= usualViews * ((params.traffic ?? 70) / 100)
  return { quiet, expected, usualViews }
}

/**
 * True when at least `cancels` paid subscriptions ended, at least `hit`
 * percent of them belonged to customers the product's errors hit, and that
 * share is at least twice the share of paying customers the errors hit: errors
 * that hit everyone say nothing about who left.
 */
export function churnAfterErrors(
  counts: { ended: number; endedHit: number; paying: number; payingHit: number },
  params: Record<string, number>,
): { churned: boolean; percent: number; usualPercent: number } {
  const percent = counts.ended > 0 ? (counts.endedHit / counts.ended) * 100 : 0
  const usualPercent = counts.paying > 0 ? (counts.payingHit / counts.paying) * 100 : 0
  const churned =
    counts.ended >= (params.cancels ?? 3) &&
    counts.endedHit > 0 &&
    percent >= (params.hit ?? 50) &&
    percent >= usualPercent * 2
  return { churned, percent: Math.round(percent), usualPercent: Math.round(usualPercent) }
}

/**
 * True when the AI cost of the last 7 whole days is `rise` percent or more
 * over the weekly average of the 4 weeks before, and at least `weekly` US
 * dollars, while revenue grew less than half as much (or fell). A product
 * with no AI cost or no revenue in those 4 weeks is not judged.
 */
export function aiOutgrowsRevenue(
  week: { ai: number; aiBefore: number; revenue: number; revenueBefore: number },
  params: Record<string, number>,
): {
  outgrows: boolean
  aiRise: number
  revenueRise: number
  aiUsual: number
  revenueUsual: number
} {
  const aiUsual = week.aiBefore / 4
  const revenueUsual = week.revenueBefore / 4
  if (aiUsual <= 0 || revenueUsual <= 0)
    return { outgrows: false, aiRise: 0, revenueRise: 0, aiUsual, revenueUsual }
  const aiRise = (week.ai / aiUsual - 1) * 100
  const revenueRise = (week.revenue / revenueUsual - 1) * 100
  const outgrows =
    week.ai >= (params.weekly ?? 10) && aiRise >= (params.rise ?? 50) && revenueRise < aiRise / 2
  return {
    outgrows,
    aiRise: Math.round(aiRise),
    revenueRise: Math.round(revenueRise),
    aiUsual,
    revenueUsual,
  }
}

/** "2026-12-16" moved by `days`. */
export function addDays(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Where a day falls for "AI cost growing faster than revenue": the last 7
 * whole days before `today`, the 28 before them, or neither.
 */
export function weekOf(day: string, today: string): 'week' | 'before' | null {
  if (day >= addDays(today, -7) && day < today) return 'week'
  if (day >= addDays(today, -35) && day < addDays(today, -7)) return 'before'
  return null
}
