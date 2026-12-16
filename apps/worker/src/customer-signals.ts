/**
 * Diagnoses that cross Money with another area: customers who paid and were
 * not seen in the product, errors on the buying path while sales fell, and
 * paying customers who cost more than they pay. Pure decisions here; the
 * queries and the incidents live in alerts.ts. They say what may be going on,
 * never what is.
 */

import type { NewCustomerSightings } from '@octadash/db'

export interface UnseenCheck {
  unseen: boolean
  /** Percent of the last week's new customers not named after paying. */
  share: number
  /** The same percent over the 4 weeks before. */
  usual: number
}

/**
 * New customers paid and were not seen: at least `unseenCustomers` of the
 * last week's, `unseenShare` percent or more of them, in a product that
 * usually names its new customers (in the 4 weeks before, at least 3 of them
 * and under half the mark unseen). A product that never names its customers
 * says nothing new. While open, it stays while one is still unseen and the
 * share is over three quarters of the mark.
 */
export function paidNotSeen(
  row: NewCustomerSightings,
  params: Record<string, number>,
  open = false,
): UnseenCheck {
  const share = row.recent > 0 ? Math.round((row.recentUnseen / row.recent) * 100) : 0
  const usual = row.before > 0 ? Math.round((row.beforeUnseen / row.before) * 100) : 0
  const mark = params.unseenShare ?? 50
  if (open) return { unseen: row.recentUnseen >= 1 && share >= mark * 0.75, share, usual }
  const watched = row.before >= 3 && usual < mark / 2
  return {
    unseen: watched && row.recentUnseen >= (params.unseenCustomers ?? 2) && share >= mark,
    share,
    usual,
  }
}

/** The hours the buying-path check reads. */
export const CHECKOUT_HOURS = 6

export interface CheckoutCheck {
  broken: boolean
  /** Percent the sales of the window are under the usual (0 when not under). */
  drop: number
}

/**
 * Errors on the buying path while sales fell: at least `checkoutPeople`
 * people hit errors on its pages in the last 6 hours, and the paid charges of
 * those hours are `salesDrop` percent or more under the same hours of the 4
 * weeks before, which held at least `usualSales`. While open, it stays while
 * the errors go on (one person is enough) and sales are under three quarters
 * of the drop.
 */
export function checkoutBroken(
  people: number,
  sales: { recent: number; usual: number },
  params: Record<string, number>,
  open = false,
): CheckoutCheck {
  const drop = sales.usual > 0 ? Math.max(0, Math.round((1 - sales.recent / sales.usual) * 100)) : 0
  const mark = (params.salesDrop ?? 50) * (open ? 0.75 : 1)
  if (sales.usual < (params.usualSales ?? 3) && !open) return { broken: false, drop }
  const hit = open ? people >= 1 : people >= (params.checkoutPeople ?? 3)
  return { broken: hit && sales.usual > 0 && drop >= mark, drop }
}

/** One customer's month: costs and what they pay, in the organization's currency (minor units). */
export interface CustomerMonth {
  projectId: string
  /** The app's customer id, as `$customer` said it. */
  customer: string
  cost: number
  revenue: number
}

/**
 * The paying customers whose costs reached `costShare` percent of what they
 * pay a month and at least `minCost` (major units of a currency with
 * `digits` decimals), the costliest first.
 */
export function unprofitable(
  months: CustomerMonth[],
  params: Record<string, number>,
  digits: number,
): CustomerMonth[] {
  const share = (params.costShare ?? 100) / 100
  const floor = (params.minCost ?? 5) * 10 ** digits
  return months
    .filter((m) => m.revenue > 0 && m.cost >= m.revenue * share && m.cost >= floor)
    .sort((a, b) => b.cost - b.revenue - (a.cost - a.revenue))
}
