import { getOrganizationSettings, type ProductLevel, serviceLevels } from '@octadash/db'
import { budgetMs, MONTH, monthBounds, monthOf } from '@octadash/uptime/sla'
import { services } from './context'

export interface SlaReport {
  /** `2026-12`. */
  month: string
  timeZone: string
  from: Date
  to: Date
  /** The month is not over: numbers count up to now. */
  partial: boolean
  products: ProductLevel[]
}

/** The month asked for (`2026-11`), or the current one in the organization's time zone. */
export function pickMonth(value: string | null | undefined, timeZone: string, now = new Date()) {
  const current = monthOf(now, timeZone)
  if (!value || !MONTH.test(value) || value > current) return current
  return value
}

/** Service levels of a month for these products (every one when null). */
export async function slaReport(
  orgId: string,
  projectIds: string[] | null,
  month: string | null | undefined,
  now = new Date(),
): Promise<SlaReport> {
  const { db } = services()
  const { timeZone } = await getOrganizationSettings(db, orgId)
  const chosen = pickMonth(month, timeZone, now)
  const { from, to } = monthBounds(chosen, timeZone)
  const products = await serviceLevels(db, orgId, { from, to, projectIds, now })
  return { month: chosen, timeZone, from, to, partial: to > now, products }
}

/** Downtime still allowed by the target (negative: over it); null without a target. */
export function budgetLeftMs(target: number | null, level: ProductLevel['level']) {
  if (target === null || level.availability === null) return null
  return budgetMs(target, level.countedMs) - level.downMs
}

const round3 = (value: number | null) => (value === null ? null : Math.round(value * 1000) / 1000)

/** One line for the MCP server, the API and the CSV. */
export function levelLine(
  target: number | null,
  level: ProductLevel['level'],
  met: boolean | null,
) {
  return {
    availabilityPercent: round3(level.availability),
    targetPercent: target,
    met,
    downtimeSeconds: Math.round(level.downMs / 1000),
    outages: level.outages,
    longestOutageSeconds: Math.round(level.longestMs / 1000),
    budgetLeftSeconds: (() => {
      const left = budgetLeftMs(target, level)
      return left === null ? null : Math.round(left / 1000)
    })(),
  }
}

/** The report as CSV: one row per product and one per monitor. */
export function slaCsv(report: SlaReport) {
  const head = [
    'month',
    'product',
    'monitor',
    'availability_percent',
    'target_percent',
    'met',
    'downtime_seconds',
    'outages',
    'longest_outage_seconds',
    'budget_left_seconds',
  ]
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return ''
    if (typeof v !== 'string') return String(v)
    // A name that a spreadsheet would run as a formula is kept as text.
    const s = /^[=+\-@]/.test(v) ? `'${v}` : v
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  const row = (product: string, monitor: string, line: ReturnType<typeof levelLine>) =>
    [
      report.month,
      product,
      monitor,
      line.availabilityPercent,
      line.targetPercent,
      line.met,
      line.downtimeSeconds,
      line.outages,
      line.longestOutageSeconds,
      line.budgetLeftSeconds,
    ]
      .map(cell)
      .join(',')
  const lines = [head.join(',')]
  for (const p of report.products) {
    lines.push(row(p.name, '', levelLine(p.target, p.level, p.met)))
    for (const m of p.monitors) lines.push(row(p.name, m.name, levelLine(m.target, m.level, m.met)))
  }
  return `${lines.join('\n')}\n`
}
