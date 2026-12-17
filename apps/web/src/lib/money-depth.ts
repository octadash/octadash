/**
 * Money in depth: the numbers investors and spreadsheets ask for, worked out
 * from what Money already keeps. Every amount here is already in the
 * organization's currency, minor units; percentages are 0 to 100 (NRR can
 * pass 100).
 */

const DAY = 86_400_000
/** A month, for "per month" rates: the same 30 days Money uses everywhere. */
const MONTH_DAYS = 30

export interface Retention {
  /** MRR kept from the customers paying at the start, with what they added: (start + expansion - contraction - churn) / start. */
  nrr: number | null
  /** The same without expansion, never above 100: (start - contraction - churn) / start. */
  grr: number | null
  /** MRR per paying customer at the end. */
  arpu: number | null
  /** Customers lost per month, of those paying at the start. */
  churn: number | null
  /** What a customer pays over their life: ARPU / monthly churn. null with no churn yet. */
  ltv: number | null
}

export function retentionOf(input: {
  start: number
  expansion: number
  contraction: number
  churn: number
  /** Customers who stopped paying in the period. */
  churned: number
  customersStart: number
  customersEnd: number
  mrrEnd: number
  from: Date
  to: Date
}): Retention {
  const { start } = input
  const days = Math.max(1, (input.to.getTime() - input.from.getTime()) / DAY)
  const nrr =
    start > 0 ? ((start + input.expansion - input.contraction - input.churn) / start) * 100 : null
  const grr =
    start > 0 ? Math.min(100, ((start - input.contraction - input.churn) / start) * 100) : null
  const arpu = input.customersEnd > 0 ? Math.round(input.mrrEnd / input.customersEnd) : null
  const churn =
    input.customersStart > 0
      ? Math.min(100, (input.churned / input.customersStart) * (MONTH_DAYS / days) * 100)
      : null
  const ltv = arpu !== null && churn !== null && churn > 0 ? Math.round(arpu / (churn / 100)) : null
  return { nrr, grr, arpu, churn, ltv }
}

export interface MethodRow {
  method: string
  count: number
  paid: number
  refunded: number
  fee: number
  /** Fees over what the charges with a known fee paid; null when the gateway reported none. */
  feeShare: number | null
  /** Charges whose fee the gateway did not report. */
  noFee: number
}

/** Per payment method, most paid first; `paidWithFee` is in the same currency as `fee`. */
export function methodRows(
  rows: {
    method: string
    count: number
    paid: number
    refunded: number
    fee: number
    withFee: number
    paidWithFee: number
  }[],
): MethodRow[] {
  const by = new Map<string, MethodRow & { paidWithFee: number }>()
  for (const r of rows) {
    const row = by.get(r.method) ?? {
      method: r.method,
      count: 0,
      paid: 0,
      refunded: 0,
      fee: 0,
      feeShare: null,
      noFee: 0,
      paidWithFee: 0,
    }
    row.count += r.count
    row.paid += r.paid
    row.refunded += r.refunded
    row.fee += r.fee
    row.noFee += r.count - r.withFee
    row.paidWithFee += r.paidWithFee
    by.set(r.method, row)
  }
  return [...by.values()]
    .map(({ paidWithFee, ...row }) => ({
      ...row,
      feeShare: paidWithFee > 0 ? (row.fee / paidWithFee) * 100 : null,
    }))
    .sort((a, b) => b.paid - a.paid || a.method.localeCompare(b.method))
}

export interface Concentration {
  customers: number
  /** Paid less refunded by customers in the period. */
  total: number
  /** Share of that from the customer who paid most. */
  top1: number | null
  /** From the 10 who paid most. */
  top10: number | null
  /** How few customers make half of it. */
  half: number
}

/** How much of the revenue hangs on a few customers. Amounts per customer, any order. */
export function concentrationOf(amounts: number[]): Concentration {
  const paying = amounts.filter((a) => a > 0).sort((a, b) => b - a)
  const total = paying.reduce((s, a) => s + a, 0)
  if (total === 0) return { customers: 0, total: 0, top1: null, top10: null, half: 0 }
  const top = (n: number) => (paying.slice(0, n).reduce((s, a) => s + a, 0) / total) * 100
  let sum = 0
  let half = 0
  for (const a of paying) {
    sum += a
    half++
    if (sum * 2 >= total) break
  }
  return { customers: paying.length, total, top1: top(1), top10: top(10), half }
}

export interface CohortRow {
  /** "2026-09". */
  cohort: string
  /** Customers who first paid in the cohort's month. */
  customers: number
  /** Revenue in the first month (index 0) and each month after, up to this month. */
  months: { amount: number; customers: number; share: number | null }[]
}

/** Month "2026-09" plus `n` months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const index = y * 12 + (m - 1) + n
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

/**
 * The cohort table: each month of new customers, how many, and what they paid
 * in their first month and each month after, with the share of the first.
 * Cells are already converted; `current` is this month, the last column.
 */
export function cohortRows(
  cells: { cohort: string; month: string; customers: number; amount: number }[],
  cohorts: string[],
  current: string,
): CohortRow[] {
  return cohorts.map((cohort) => {
    const mine = cells.filter((c) => c.cohort === cohort)
    const at = (month: string) => {
      const list = mine.filter((c) => c.month === month)
      return {
        amount: list.reduce((s, c) => s + c.amount, 0),
        customers: list.reduce((s, c) => s + c.customers, 0),
      }
    }
    const first = at(cohort)
    const months: CohortRow['months'] = []
    for (let i = 0; addMonths(cohort, i) <= current; i++) {
      const cell = at(addMonths(cohort, i))
      months.push({
        ...cell,
        share: first.amount > 0 ? (cell.amount / first.amount) * 100 : null,
      })
    }
    return { cohort, customers: first.customers, months }
  })
}

export interface Recovery {
  /** Subscriptions whose charge failed in the period. */
  failing: number
  /** Paid by a later charge within 30 days, and what those charges paid. */
  recovered: number
  recoveredAmount: number
  /** Not paid yet, failed less than 30 days ago: the gateway may still retry. */
  open: number
  openAmount: number
  /** Not paid 30 days after failing. */
  lost: number
  lostAmount: number
  /** Recovered of those already decided (recovered + lost). */
  rate: number | null
  /** Median days from the first failure to the charge that paid it. */
  medianDays: number | null
}

/** Failed subscriptions, amounts already converted, sorted into recovered, still open and lost. */
export function recoveryOf(
  rows: { failedAt: Date; amount: number; recoveredAt: Date | null; recovered: number }[],
  now: Date,
  windowDays: number,
): Recovery {
  const out: Recovery = {
    failing: rows.length,
    recovered: 0,
    recoveredAmount: 0,
    open: 0,
    openAmount: 0,
    lost: 0,
    lostAmount: 0,
    rate: null,
    medianDays: null,
  }
  const days: number[] = []
  for (const r of rows) {
    if (r.recoveredAt) {
      out.recovered++
      out.recoveredAmount += r.recovered
      days.push((r.recoveredAt.getTime() - r.failedAt.getTime()) / DAY)
    } else if (now.getTime() - r.failedAt.getTime() < windowDays * DAY) {
      out.open++
      out.openAmount += r.amount
    } else {
      out.lost++
      out.lostAmount += r.amount
    }
  }
  const decided = out.recovered + out.lost
  out.rate = decided > 0 ? (out.recovered / decided) * 100 : null
  if (days.length > 0) {
    days.sort((a, b) => a - b)
    const mid = Math.floor(days.length / 2)
    const median =
      days.length % 2 === 1
        ? (days[mid] as number)
        : ((days[mid - 1] as number) + (days[mid] as number)) / 2
    out.medianDays = Math.round(median * 10) / 10
  }
  return out
}
