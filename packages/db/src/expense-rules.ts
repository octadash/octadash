/**
 * The rules of expenses that need no database: what a valid expense is, its
 * charges month by month and how a charge divides between products. Kept
 * apart so the panel's forms can show the same preview in the browser.
 */

export type ExpenseKind = 'once' | 'installments' | 'recurring'
export type ExpenseOwner = 'product' | 'products' | 'all' | 'general' | 'ignore'
export type ExpenseSplit = 'percent' | 'equal' | 'traffic' | 'revenue'
/**
 * Which month a charge counts in: `paid`, the month the money goes out (like
 * the card statement); `use`, the months it pays for (an annual plan, 1/12 in
 * each of its 12 months; a purchase with no months of use, the month bought).
 */
export type ExpenseBasis = 'paid' | 'use'

/** The basis Result opens with: which product loses money depends on the months of use. */
export const DEFAULT_BASIS: ExpenseBasis = 'use'

/** A basis from a link or an AI app; `bought`, its old name, is `use`. */
export function parseBasis(value: unknown): ExpenseBasis {
  if (value === 'paid') return 'paid'
  if (value === 'use' || value === 'bought') return 'use'
  return DEFAULT_BASIS
}

export const EXPENSE_KINDS: readonly ExpenseKind[] = ['once', 'installments', 'recurring']
export const EXPENSE_OWNERS: readonly ExpenseOwner[] = [
  'product',
  'products',
  'all',
  'general',
  'ignore',
]
export const EXPENSE_SPLITS: readonly ExpenseSplit[] = ['percent', 'equal', 'traffic', 'revenue']
export const EXPENSE_CATEGORIES = [
  'infra',
  'tools',
  'ai',
  'domains',
  'marketing',
  'people',
  'investment',
  'testing',
  'tax',
  'fees',
  'other',
] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

export interface ExpenseShare {
  projectId: string
  /** Percent of the expense, for the `percent` split; null otherwise. */
  percent: number | null
}

export interface ExpenseInput {
  description: string
  vendor: string
  category: ExpenseCategory
  tag: string
  /** Minor units: the total for `once` and `installments`, one charge for `recurring`. */
  amount: number
  currency: string
  kind: ExpenseKind
  /** "2026-11-29": the day of the purchase; for a tax, a day of the month it is about. */
  boughtOn: string
  /** The day the first charge is paid. */
  firstPaymentOn: string
  /** Parts of an `installments` purchase; 1 otherwise. */
  installments: number
  /** How often a `recurring` expense charges. */
  every: 'month' | 'year'
  /** The last day a `recurring` expense charges; null while it goes on. */
  endsOn: string | null
  /**
   * How many months a `once` or `installments` purchase pays for, from the
   * day bought (an annual plan paid up front: 12); null: the month bought.
   * A `recurring` expense covers its `every`. Read by the `use` basis.
   */
  coversMonths: number | null
  owner: ExpenseOwner
  split: ExpenseSplit
  shares: ExpenseShare[]
}

/** A receipt attached to an expense; the file itself is in the file storage. */
export interface ExpenseReceipt {
  name: string
  type: string
  bytes: number
}

export interface Expense extends ExpenseInput {
  id: string
  orgId: string
  createdBy: string | null
  createdAt: string
  updatedAt: string
  /** Left out where it does not matter (the cost math). */
  receipt?: ExpenseReceipt | null
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const isDay = (value: string | null | undefined): value is string =>
  !!value && DAY_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

/**
 * What is wrong with an expense, or null. The codes name the field:
 * `description`, `amount`, `currency`, `kind`, `category`, `dates`,
 * `installments`, `ends`, `covers`, `owner`, `split`, `shares`, `percent`.
 */
export function checkExpense(input: ExpenseInput): string | null {
  const description = input.description.trim()
  if (description.length < 1 || description.length > 200) return 'description'
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) return 'amount'
  if (!/^[A-Z]{3}$/.test(input.currency)) return 'currency'
  if (!EXPENSE_KINDS.includes(input.kind)) return 'kind'
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(input.category)) return 'category'
  if (!isDay(input.boughtOn) || !isDay(input.firstPaymentOn)) return 'dates'
  if (
    !Number.isInteger(input.installments) ||
    input.installments < 1 ||
    input.installments > 120 ||
    (input.kind !== 'installments' && input.installments !== 1)
  )
    return 'installments'
  if (input.endsOn !== null && (!isDay(input.endsOn) || input.endsOn < input.firstPaymentOn))
    return 'ends'
  if (
    input.coversMonths !== null &&
    (!Number.isInteger(input.coversMonths) ||
      input.coversMonths < 1 ||
      input.coversMonths > 120 ||
      input.kind === 'recurring')
  )
    return 'covers'
  if (!EXPENSE_OWNERS.includes(input.owner)) return 'owner'
  if (!EXPENSE_SPLITS.includes(input.split)) return 'split'
  const ids = new Set(input.shares.map((s) => s.projectId))
  if (ids.size !== input.shares.length) return 'shares'
  if (input.owner === 'product' && input.shares.length !== 1) return 'shares'
  if (input.owner === 'products' && input.shares.length < 1) return 'shares'
  if (['all', 'general', 'ignore'].includes(input.owner) && input.shares.length > 0) return 'shares'
  if (input.owner === 'products' && input.split === 'percent') {
    let sum = 0
    for (const s of input.shares) {
      if (s.percent === null || !(s.percent > 0) || s.percent > 100) return 'percent'
      sum += s.percent
    }
    if (sum > 100.0001) return 'percent'
  }
  return null
}

export interface TaxRate {
  /** null: the organization's rate, for every product without its own. */
  projectId: string | null
  percent: number
}

/** The rate a product's revenue pays: its own, else the organization's, else none. */
export function taxRateFor(rates: TaxRate[], projectId: string | null): number | null {
  const own = projectId ? rates.find((r) => r.projectId === projectId) : undefined
  if (own) return own.percent
  return rates.find((r) => r.projectId === null)?.percent ?? null
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `day` moved `months` months on, kept in the month when it has fewer days ("01-31" + 1 is "02-28"). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const index = y * 12 + (m - 1) + months
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`
}

/** A credit card the organization pays with: the day its bill closes and the day it is due. */
export interface PaymentCard {
  id: string
  name: string
  closingDay: number
  dueDay: number
}

/** What is wrong with a card, or null: `name` or `days`. */
export function checkCard(card: { name: string; closingDay: number; dueDay: number }) {
  const name = card.name.trim()
  if (name.length < 1 || name.length > 60) return 'name'
  const day = (n: number) => Number.isInteger(n) && n >= 1 && n <= 31
  if (!day(card.closingDay) || !day(card.dueDay)) return 'days'
  return null
}

const dayIn = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${month}-${pad(Math.min(day, last))}`
}

/**
 * The day a purchase on a card is paid: the due day of the bill it falls in.
 * A purchase on or after the closing day goes to the next bill; the bill is
 * due in the month it closes when the due day comes after the closing day,
 * else in the month after. Days past a month's end fall on its last day.
 */
export function cardDueDate(boughtOn: string, closingDay: number, dueDay: number): string {
  const month = boughtOn.slice(0, 7)
  const closes = dayIn(month, closingDay)
  const billMonth = boughtOn >= closes ? addMonths(`${month}-01`, 1).slice(0, 7) : month
  const dueMonth = dueDay > closingDay ? billMonth : addMonths(`${billMonth}-01`, 1).slice(0, 7)
  return dayIn(dueMonth, dueDay)
}

/**
 * `total` minor units in `parts` whole parts that add up to it: the first
 * parts carry the cents left over (20000 in 3 is 6667, 6667, 6666).
 */
export function splitCents(total: number, parts: number): number[] {
  const n = Math.max(1, Math.floor(parts))
  const base = Math.floor(total / n)
  const left = total - base * n
  return Array.from({ length: n }, (_, i) => base + (i < left ? 1 : 0))
}

export interface ExpenseCharge {
  day: string
  /** Minor units of the expense's currency. */
  amount: number
  /** Which charge this is, from 1. */
  number: number
  /** How many there are; null for a recurring expense. */
  of: number | null
}

/** `amount` from `day` in `months` monthly parts that add up to it. */
function spread(day: string, amount: number, months: number): ExpenseCharge[] {
  return splitCents(amount, months).map((part, i) => ({
    day: addMonths(day, i),
    amount: part,
    number: i + 1,
    of: months,
  }))
}

/**
 * The charges of an expense from `from` to `to` (inclusive, "YYYY-MM-DD").
 *
 * Paid basis: a purchase on the day it is paid, each installment on its own
 * month from the first payment, a subscription on each of its days.
 *
 * Use basis: the months a charge pays for. A purchase with `coversMonths`
 * spreads its total over those months from the day bought (an annual plan
 * of 1200.00 is 100.00 a month, however it was paid); without it, the whole
 * purchase counts on the day bought. A yearly subscription spreads each
 * charge over its 12 months; a monthly one counts on its days.
 *
 * A tax counts on the month it is about (`boughtOn`) in both, where it
 * replaces the estimate.
 */
export function expenseCharges(
  expense: Pick<
    ExpenseInput,
    'kind' | 'amount' | 'boughtOn' | 'firstPaymentOn' | 'installments' | 'every' | 'endsOn'
  > & { category?: string; coversMonths?: number | null },
  basis: ExpenseBasis,
  from: string,
  to: string,
): ExpenseCharge[] {
  const inRange = (c: ExpenseCharge) => c.day >= from && c.day <= to
  if (expense.category === 'tax' && expense.kind !== 'recurring') {
    return [{ day: expense.boughtOn, amount: expense.amount, number: 1, of: 1 }].filter(inRange)
  }
  if (expense.kind !== 'recurring') {
    const n = expense.kind === 'installments' ? Math.max(1, expense.installments) : 1
    if (basis === 'use') {
      const months = Math.max(1, Math.min(120, Math.floor(expense.coversMonths ?? 1)))
      if (months > 1) return spread(expense.boughtOn, expense.amount, months).filter(inRange)
      return [{ day: expense.boughtOn, amount: expense.amount, number: 1, of: n }].filter(inRange)
    }
    if (expense.kind === 'once')
      return [{ day: expense.firstPaymentOn, amount: expense.amount, number: 1, of: 1 }].filter(
        inRange,
      )
    return spread(expense.firstPaymentOn, expense.amount, n).filter(inRange)
  }
  const step = expense.every === 'year' ? 12 : 1
  const last = expense.endsOn && expense.endsOn < to ? expense.endsOn : to
  const out: ExpenseCharge[] = []
  for (let i = 0; i < 1200; i++) {
    const day = addMonths(expense.firstPaymentOn, i * step)
    if (day > last) break
    if (basis === 'use' && step > 1) {
      // Each yearly charge pays for the 12 months from its day.
      for (const part of spread(day, expense.amount, step))
        if (inRange(part)) out.push({ ...part, number: i + 1, of: null })
    } else if (day >= from) out.push({ day, amount: expense.amount, number: i + 1, of: null })
  }
  return out
}

export interface ExpensePart {
  /** null: general, the organization's and no product's. */
  projectId: string | null
  amount: number
}

export interface DivideContext {
  /** Whether a product still exists; a deleted product's part goes to general. */
  exists: (projectId: string) => boolean
  /** The products that existed on the day of the charge, for `all`. */
  active: string[]
  /** A product's weight for the `traffic` and `revenue` splits (visitors, revenue). */
  weight?: (projectId: string) => number
}

/** `amount` in whole parts proportional to `weights`, adding up to it (largest remainder). */
function byWeight(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return splitCents(amount, weights.length)
  const exact = weights.map((w) => (amount * w) / total)
  const parts = exact.map(Math.floor)
  let left = amount - parts.reduce((a, b) => a + b, 0)
  const order = exact.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) {
    if (left <= 0) break
    parts[i] = (parts[i] ?? 0) + 1
    left -= 1
  }
  return parts
}

/**
 * Who pays one charge: product parts and the general part, adding up to the
 * charge (integer amounts). Ignored expenses pay nothing anywhere. With the
 * percent split, what the percents leave goes to general.
 */
export function divideCharge(
  expense: Pick<ExpenseInput, 'owner' | 'split' | 'shares'>,
  amount: number,
  ctx: DivideContext,
): ExpensePart[] {
  if (expense.owner === 'ignore' || amount === 0) return []
  if (expense.owner === 'general') return [{ projectId: null, amount }]
  const general = (rest: number, parts: ExpensePart[]) =>
    rest > 0 ? [...parts, { projectId: null, amount: rest }] : parts
  if (expense.owner === 'product') {
    const id = expense.shares[0]?.projectId
    return id && ctx.exists(id) ? [{ projectId: id, amount }] : [{ projectId: null, amount }]
  }
  if (expense.owner === 'products' && expense.split === 'percent') {
    const percents = expense.shares.map((s) => s.percent ?? 0)
    const sum = percents.reduce((a, b) => a + b, 0)
    const weights = [...percents, Math.max(0, 100 - sum)]
    const pieces = byWeight(amount, weights)
    const parts: ExpensePart[] = []
    let rest = pieces[pieces.length - 1] ?? 0
    expense.shares.forEach((s, i) => {
      const piece = pieces[i] ?? 0
      if (piece === 0) return
      if (ctx.exists(s.projectId)) parts.push({ projectId: s.projectId, amount: piece })
      else rest += piece
    })
    return general(rest, parts)
  }
  const targets = expense.owner === 'all' ? ctx.active : expense.shares.map((s) => s.projectId)
  if (targets.length === 0) return [{ projectId: null, amount }]
  const weighted = (expense.split === 'traffic' || expense.split === 'revenue') && ctx.weight
  const weights = targets.map((id) =>
    !ctx.exists(id) ? (weighted ? 0 : 1) : weighted ? Math.max(0, ctx.weight?.(id) ?? 0) : 1,
  )
  const pieces = byWeight(amount, weights)
  const parts: ExpensePart[] = []
  let rest = 0
  targets.forEach((projectId, i) => {
    const piece = pieces[i] ?? 0
    if (piece === 0) return
    if (ctx.exists(projectId)) parts.push({ projectId, amount: piece })
    else rest += piece
  })
  return general(rest, parts)
}
