import {
  checkExpense,
  divideCharge,
  type Expense,
  type ExpenseBasis,
  type ExpenseCategory,
  type ExpenseInput,
  expenseCharges,
} from '@octadash/db/expense-rules'

/** One part of one charge of an expense, as it lands in the books. */
export interface LedgerRow {
  expenseId: string
  day: string
  /** null: general, the organization's and no product's. */
  projectId: string | null
  /** Minor units of the organization's currency. */
  amount: number
  category: ExpenseCategory
  /** Which charge (from 1) and of how many (null: recurring). */
  number: number
  of: number | null
}

export interface LedgerContext {
  basis: ExpenseBasis
  from: string
  to: string
  /** The products that exist, with the month they were created ("2026-11"). */
  projects: { id: string; month: string }[]
  /** Minor units of `currency` on `day` in the organization's currency; 0 when no rate. */
  convert: (amount: number, currency: string, day: string) => number
  /** Visitors per product on a day, for the traffic split. */
  visitors?: (day: string) => Map<string, number> | undefined
  /** Revenue of a product in a month ("2026-11"), for the revenue split. */
  revenue?: (projectId: string, month: string) => number
}

/**
 * Every expense's charges from `from` to `to`, divided between products and
 * general, in the organization's currency. Each part is converted at its
 * day's rate after the division, so the cents of a division add up.
 *
 * "Every product" is the products that existed in the month of the charge
 * (created that month or before): a product made later does not take a part
 * of closed months. When none existed yet, the products there are now.
 */
export function expenseLedger(expenses: Expense[], ctx: LedgerContext): LedgerRow[] {
  const existing = new Set(ctx.projects.map((p) => p.id))
  const rows: LedgerRow[] = []
  for (const expense of expenses) {
    if (expense.owner === 'ignore') continue
    for (const charge of expenseCharges(expense, ctx.basis, ctx.from, ctx.to)) {
      const month = charge.day.slice(0, 7)
      const active = ctx.projects.filter((p) => p.month <= month).map((p) => p.id)
      const visitors = expense.split === 'traffic' ? ctx.visitors?.(charge.day) : undefined
      const weight =
        expense.split === 'traffic'
          ? (id: string) => visitors?.get(id) ?? 0
          : expense.split === 'revenue' && ctx.revenue
            ? (id: string) => ctx.revenue?.(id, month) ?? 0
            : undefined
      const parts = divideCharge(expense, charge.amount, {
        exists: (id) => existing.has(id),
        active: active.length > 0 ? active : [...existing],
        weight,
      })
      for (const part of parts) {
        const amount = ctx.convert(part.amount, expense.currency, charge.day)
        if (!amount) continue
        rows.push({
          expenseId: expense.id,
          day: charge.day,
          projectId: part.projectId,
          amount,
          category: expense.category,
          number: charge.number,
          of: charge.of,
        })
      }
    }
  }
  return rows
}

/** Whether an expense gives `projectIds` (null: every product) a part, ever. */
export function expenseTouches(expense: Expense, projectIds: string[] | null): boolean {
  if (projectIds === null) return true
  if (expense.owner === 'all') return projectIds.length > 0
  if (expense.owner === 'product' || expense.owner === 'products')
    return expense.shares.some((s) => projectIds.includes(s.projectId))
  return false
}

const pad = (n: number) => String(n).padStart(2, '0')

/** "2026-11" → first and last day. */
export function monthSpan(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${month}-01`, to: `${month}-${pad(last)}` }
}

/** Months from `from` to `to` ("2026-01" to "2026-11"), inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number) as [number, number]
  const [ty, tm] = to.split('-').map(Number) as [number, number]
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${pad(m)}`)
    m += 1
    if (m === 13) {
      m = 1
      y += 1
    }
    if (out.length > 1200) break
  }
  return out
}

/** `month` moved by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const index = y * 12 + (m - 1) + delta
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`
}

/** A `?month=` value, or the current month. */
export function parseMonth(value: unknown, today: string): string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
    ? value
    : today.slice(0, 7)
}

/** An expense as a form or an AI app sends it, before it is checked. */
export interface ExpenseDraft {
  description: string
  vendor?: string
  category?: string
  tag?: string
  /** Minor units. */
  amount: number
  currency: string
  kind: string
  boughtOn: string
  /** The first payment day; the purchase day when left out. */
  firstPaymentOn?: string | null
  installments?: number
  every?: string
  endsOn?: string | null
  /** Months of use a purchase pays for; null or left out: the month bought. */
  coversMonths?: number | null
  owner: string
  split?: string
  shares?: { projectId: string; percent?: number | null }[]
}

/**
 * A draft as an expense, or what is wrong with it (the codes of
 * `checkExpense`, and `product` for a share of a product that is not this
 * organization's).
 */
export function expenseFromDraft(
  draft: ExpenseDraft,
  products: Set<string>,
): { input: ExpenseInput } | { error: string } {
  const kind = draft.kind as ExpenseInput['kind']
  const owner = draft.owner as ExpenseInput['owner']
  const split = (draft.split ?? 'percent') as ExpenseInput['split']
  const shares = (draft.shares ?? []).map((s) => ({
    projectId: s.projectId,
    percent: owner === 'products' && split === 'percent' ? (s.percent ?? null) : null,
  }))
  if (shares.some((s) => !products.has(s.projectId))) return { error: 'product' }
  const input: ExpenseInput = {
    description: draft.description.trim(),
    vendor: (draft.vendor ?? '').trim(),
    category: (draft.category || 'other') as ExpenseCategory,
    tag: (draft.tag ?? '').trim(),
    amount: Math.round(draft.amount),
    currency: draft.currency.trim().toUpperCase(),
    kind,
    boughtOn: draft.boughtOn,
    firstPaymentOn: draft.firstPaymentOn || draft.boughtOn,
    installments: kind === 'installments' ? Math.round(draft.installments ?? 1) : 1,
    every: draft.every === 'year' ? 'year' : 'month',
    endsOn: kind === 'recurring' ? draft.endsOn || null : null,
    coversMonths: kind === 'recurring' ? null : (draft.coversMonths ?? null),
    owner,
    split: owner === 'products' || owner === 'all' ? split : 'percent',
    shares: owner === 'product' || owner === 'products' ? shares : [],
  }
  if (owner === 'all' && split === 'percent') input.split = 'equal'
  const wrong = checkExpense(input)
  return wrong ? { error: wrong } : { input }
}

/** Days between two "YYYY-MM-DD" days, either way. */
const daysApart = (a: string, b: string) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000

const sameText = (a: string, b: string) => {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
  return norm(a) !== '' && norm(a) === norm(b)
}

/**
 * An expense already typed in that this one likely repeats: same amount,
 * currency and way of paying, bought within 3 days, and the same vendor or
 * description. `id` is the expense being edited, never its own duplicate.
 */
export function likelyDuplicate(
  input: Pick<ExpenseInput, 'amount' | 'currency' | 'kind' | 'boughtOn' | 'vendor' | 'description'>,
  existing: Expense[],
  id?: string,
): Expense | null {
  return (
    existing.find(
      (e) =>
        e.id !== id &&
        e.amount === input.amount &&
        e.currency.toUpperCase() === input.currency.toUpperCase() &&
        e.kind === input.kind &&
        daysApart(e.boughtOn, input.boughtOn) <= 3 &&
        (sameText(e.vendor, input.vendor) || sameText(e.description, input.description)),
    ) ?? null
  )
}
