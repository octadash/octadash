import {
  type ExpenseBasis,
  firstPaymentDay,
  getOrganizationSettings,
  listExpenses,
  listProjects,
  listTaxRates,
  type TaxRate,
  taxRateFor,
} from '@octadash/db'
import { marginOf } from '@/lib/costs'
import { monthSpan, monthsBetween } from '@/lib/expenses'
import { dayIn } from '@/lib/period'
import { services } from './context'
import { loadCosts, type MonthLine } from './costs'

/** From revenue to result, in minor units of the organization's currency. */
export interface ResultTotals {
  /** Paid less refunds. */
  gross: number
  /** What the gateways kept. */
  fees: number
  /** The tax paid when it was typed in for the month, else the estimate. */
  tax: number
  /** Months of the total whose tax is an estimate (rate × revenue). */
  estimatedMonths: number
  /** Gross less fees and tax. */
  net: number
  costs: number
  /** Net less costs. */
  result: number
  /** Result over gross, in percent; null without revenue. */
  margin: number | null
}

export interface ResultRow {
  /** null: general, the organization's and no product's. */
  project: { id: string; name: string; slug: string } | null
  month: ResultTotals
  year: ResultTotals
  all: ResultTotals
}

export interface ResultData {
  currency: string
  timeZone: string
  /** "2026-11" */
  month: string
  basis: ExpenseBasis
  /** Today in the organization's time zone. */
  today: string
  /** The first month with any revenue, cost or expense. */
  since: string
  /** The last day counted: the month's end, or today in the current month. */
  through: string
  totals: { month: ResultTotals; year: ResultTotals; all: ResultTotals }
  /** One row per product in scope; general last, for every product only. */
  rows: ResultRow[]
  /** The last 12 months up to `month`. */
  series: { month: string; gross: number; deductions: number; costs: number; result: number }[]
  rates: TaxRate[]
  unconverted: string[]
  complete: boolean
}

const empty = (): ResultTotals => ({
  gross: 0,
  fees: 0,
  tax: 0,
  estimatedMonths: 0,
  net: 0,
  costs: 0,
  result: 0,
  margin: null,
})

function close(t: ResultTotals): ResultTotals {
  const net = t.gross - t.fees - t.tax
  const result = net - t.costs
  return { ...t, net, result, margin: marginOf(t.gross, t.gross - result) }
}

/**
 * The Result page: for each product and month, revenue less gateway fees and
 * tax, less every cost, from the organization's first data to `month`.
 *
 * Tax: what was typed in as a tax expense for the product and month; without
 * one, the product's rate (or the organization's) on its revenue. A tax the
 * organization typed in without a product replaces the estimates of that
 * month. Octadash never works a rate out.
 */
export async function loadResult(
  orgId: string,
  projectIds: string[] | null,
  month: string,
  basis: ExpenseBasis,
  now = new Date(),
): Promise<ResultData> {
  const { db, clickhouse } = services()
  const [settings, projects, expenses, rates] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listExpenses(db, orgId),
    listTaxRates(db, orgId),
  ])
  const { timeZone, currency } = settings
  const today = dayIn(now, timeZone)
  const wanted = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : today.slice(0, 7)
  const chosen = wanted > today.slice(0, 7) ? today.slice(0, 7) : wanted
  const span = monthSpan(chosen)
  const through = span.to > today ? today : span.to
  const firstPaid = await firstPaymentDay(clickhouse, orgId, timeZone).catch(() => null)
  const starts = [
    firstPaid,
    ...expenses.flatMap((e) => [e.boughtOn, e.firstPaymentOn]),
    ...projects.map((p) => dayIn(p.created_at, timeZone)),
  ].filter((d): d is string => !!d && d <= through)
  const tenYears = `${Number(chosen.slice(0, 4)) - 10}-01-01`
  const first = starts.sort()[0] ?? span.from
  const from = first < tenYears ? tenYears : first
  const since = from.slice(0, 7)
  const startOfYear = `${chosen.slice(0, 4)}-01`

  const data = await loadCosts(
    orgId,
    projectIds,
    { period: { id: 'custom', from: `${since}-01`, to: through } },
    now,
    { lite: true, basis, months: true },
  )

  const scoped = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const generalTax = new Set(
    data.months.filter((l) => l.projectId === null && l.tax !== 0).map((l) => l.month),
  )
  const totalsOf = (lines: MonthLine[], months: string[]) => {
    const t = empty()
    const set = new Set(months)
    for (const l of lines) {
      if (!set.has(l.month)) continue
      t.gross += l.gross - l.refunded
      t.fees += l.fee
      t.costs += l.cost
      if (l.tax !== 0 || l.projectId === null) t.tax += l.tax
      else if (!generalTax.has(l.month)) {
        const rate = taxRateFor(rates, l.projectId)
        const estimate = rate === null ? 0 : ((l.gross - l.refunded) * rate) / 100
        if (estimate !== 0) {
          t.tax += estimate
          t.estimatedMonths += 1
        }
      }
    }
    return close(t)
  }
  const monthsAll = monthsBetween(since, chosen)
  const monthsYear = monthsAll.filter((m) => m >= startOfYear)
  const linesOf = (projectId: string | null) => data.months.filter((l) => l.projectId === projectId)
  const rowOf = (projectId: string | null): Omit<ResultRow, 'project'> => {
    const lines = linesOf(projectId)
    return {
      month: totalsOf(lines, [chosen]),
      year: totalsOf(lines, monthsYear),
      all: totalsOf(lines, monthsAll),
    }
  }
  const rows: ResultRow[] = scoped.map((p) => ({
    project: { id: p.id, name: p.name, slug: p.slug },
    ...rowOf(p.id),
  }))
  if (projectIds === null) {
    const general = rowOf(null)
    if (general.all.costs !== 0 || general.all.tax !== 0) rows.push({ project: null, ...general })
  }
  rows.sort((a, b) =>
    a.project === null ? 1 : b.project === null ? -1 : a.month.result - b.month.result,
  )
  const sumRows = (pick: (r: ResultRow) => ResultTotals) => {
    const t = empty()
    for (const r of rows) {
      const x = pick(r)
      t.gross += x.gross
      t.fees += x.fees
      t.tax += x.tax
      t.estimatedMonths += x.estimatedMonths
      t.costs += x.costs
    }
    return close(t)
  }
  const series = monthsAll.slice(-12).map((m) => {
    const t = totalsOf(data.months, [m])
    return {
      month: m,
      gross: t.gross,
      deductions: t.fees + t.tax,
      costs: t.costs,
      result: t.result,
    }
  })
  return {
    currency,
    timeZone,
    month: chosen,
    basis,
    today,
    since,
    through,
    totals: {
      month: sumRows((r) => r.month),
      year: sumRows((r) => r.year),
      all: sumRows((r) => r.all),
    },
    rows,
    series,
    rates,
    unconverted: data.unconverted,
    complete: data.complete,
  }
}
