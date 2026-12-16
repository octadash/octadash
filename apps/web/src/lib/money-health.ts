import type { PaymentProblem, RefundsAndDisputes, TrialStats } from '@octadash/db'

/** Charges of one kind: how many, how much (organization currency, minor units), the oldest. */
export interface ChargeSum {
  count: number
  amount: number
  oldest: Date | null
}

/** What went wrong with the money in a scope, as Money's "Payment problems" shows it. */
export interface MoneyHealth {
  /** Open now, whatever the period. */
  pending: ChargeSum
  overdue: ChargeSum
  /** Refused in the period, with the reasons the gateways gave, most frequent first. */
  declined: ChargeSum & { reasons: { reason: string; count: number; amount: number }[] }
  refunds: {
    count: number
    amount: number
    /** Share of the money paid in the period that went back as refunds, or null without payments. */
    rate: number | null
  }
  chargebacks: Record<'open' | 'won' | 'lost', { count: number; amount: number }> & {
    /** Chargebacks per charge paid in the period, in percent; null without payments. */
    rate: number | null
  }
  /** null when no subscription in scope ever had a trial. */
  trials: {
    started: number
    ended: number
    converted: number
    /** Converted of ended, in percent; null when none ended in the period. */
    rate: number | null
    inTrial: number
  } | null
}

/** Reasons beyond these are summed as "other". */
export const SHOWN_REASONS = 6

const sum = (): ChargeSum => ({ count: 0, amount: 0, oldest: null })

function add(target: ChargeSum, count: number, amount: number, oldest: Date) {
  target.count += count
  target.amount += amount
  if (!target.oldest || oldest < target.oldest) target.oldest = oldest
}

/**
 * Sums the rows of every product and currency into one view, converting each
 * amount with `convert` (to the organization's currency, minor units). Nothing
 * is rounded here: amounts stay in minor units as converted.
 */
export function moneyHealth(
  problems: PaymentProblem[],
  refunds: RefundsAndDisputes[],
  trials: TrialStats[],
  convert: (amount: number, currency: string) => number,
): MoneyHealth {
  const pending = sum()
  const overdue = sum()
  const declined = { ...sum(), reasons: [] as { reason: string; count: number; amount: number }[] }
  const reasons = new Map<string, { count: number; amount: number }>()
  for (const p of problems) {
    const amount = convert(p.amount, p.currency)
    if (p.status === 'pending') add(pending, p.count, amount, p.oldest)
    else if (p.status === 'overdue') add(overdue, p.count, amount, p.oldest)
    else {
      add(declined, p.count, amount, p.oldest)
      const reason = reasons.get(p.failure) ?? { count: 0, amount: 0 }
      reason.count += p.count
      reason.amount += amount
      reasons.set(p.failure, reason)
    }
  }
  const sorted = [...reasons.entries()]
    .map(([reason, r]) => ({ reason, ...r }))
    .sort((a, b) => b.count - a.count || b.amount - a.amount)
  declined.reasons = sorted.slice(0, SHOWN_REASONS)
  const rest = sorted.slice(SHOWN_REASONS)
  if (rest.length > 0)
    declined.reasons.push({
      reason: 'other',
      count: rest.reduce((n, r) => n + r.count, 0),
      amount: rest.reduce((n, r) => n + r.amount, 0),
    })

  let paidCount = 0
  let paidAmount = 0
  const refund = { count: 0, amount: 0 }
  const disputes = {
    open: { count: 0, amount: 0 },
    won: { count: 0, amount: 0 },
    lost: { count: 0, amount: 0 },
  }
  for (const r of refunds) {
    paidCount += r.paidCount
    paidAmount += convert(r.paidAmount, r.currency)
    refund.count += r.refundCount
    refund.amount += convert(r.refundAmount, r.currency)
    for (const state of ['open', 'won', 'lost'] as const) {
      disputes[state].count += r.disputes[state].count
      disputes[state].amount += convert(r.disputes[state].amount, r.currency)
    }
  }
  const disputeCount = disputes.open.count + disputes.won.count + disputes.lost.count

  const t = trials.reduce(
    (acc, r) => ({
      started: acc.started + r.started,
      ended: acc.ended + r.ended,
      converted: acc.converted + r.converted,
      inTrial: acc.inTrial + r.inTrial,
    }),
    { started: 0, ended: 0, converted: 0, inTrial: 0 },
  )

  return {
    pending,
    overdue,
    declined,
    refunds: { ...refund, rate: paidAmount > 0 ? (refund.amount / paidAmount) * 100 : null },
    chargebacks: { ...disputes, rate: paidCount > 0 ? (disputeCount / paidCount) * 100 : null },
    trials:
      trials.length === 0
        ? null
        : { ...t, rate: t.ended > 0 ? (t.converted / t.ended) * 100 : null },
  }
}
