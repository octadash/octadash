import {
  addCashBalance,
  cardDueDate,
  DEFAULT_BASIS,
  deleteCard,
  deleteExpense,
  EXPENSE_CATEGORIES,
  type Expense,
  expenseCharges,
  getExpense,
  getOrganizationSettings,
  isCurrency,
  listCards,
  listExpenses,
  listProjects,
  listTaxRates,
  parseBasis,
  saveCard,
  saveExpense,
  setTaxRate,
} from '@octadash/db'
import { z } from 'zod'
import { parseAmount } from '@/lib/costs'
import {
  type ExpenseDraft,
  expenseFromDraft,
  expenseTouches,
  likelyDuplicate,
  monthSpan,
} from '@/lib/expenses'
import { digitsOf } from '@/lib/money'
import { dayIn } from '@/lib/period'
import { RECEIPT_MAX_BYTES } from '@/lib/receipts'
import { services } from './context'
import { oneProduct, type Project, panelUrl, productsOf, slugOf, type Tool } from './mcp-shared'
import { attachReceipt, dropReceiptFile, removeReceipt } from './receipts'
import { loadResult, type ResultTotals } from './result'

/**
 * Expenses typed in and Result: the same as Costs › Expenses and Result in
 * the panel. Amounts go in and out in major units ("29.90"), never rounded.
 */

const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM')

const PROBLEMS: Record<string, string> = {
  description: 'description: 1 to 200 characters.',
  amount: 'amount: more than zero.',
  currency: 'currency: three letters, such as BRL or USD.',
  kind: 'kind: once, installments or recurring.',
  category: `category: one of ${EXPENSE_CATEGORIES.join(', ')}.`,
  dates: 'bought_on and first_payment_on are dates: YYYY-MM-DD.',
  installments: 'installments: 2 to 120, only with kind installments.',
  ends: 'ends_on is on or after first_payment_on.',
  covers: 'covers_months: 1 to 120, only with kind once or installments.',
  owner: 'owner: product, products, all, general or ignore.',
  split: 'split: percent, equal, traffic or revenue.',
  shares:
    'shares: one product for owner product, one or more for products, none for all, general and ignore.',
  percent: 'percent: each share above 0 and together 100 or less (what is left goes to general).',
  product: 'A product in shares is not in this organization.',
}

const shareInput = z.object({
  product: z.string().describe('Product slug or name, from list_products.'),
  percent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'With split percent: this product’s percent. What the percents leave goes to general.',
    ),
})

const fields = {
  description: z.string().trim().min(1).max(200).describe('What it was: "NFC plates".'),
  amount: z
    .string()
    .describe(
      'In the currency, as typed: "29.90". The total for once and installments; each charge for recurring.',
    ),
  currency: z.string().length(3).optional().describe('BRL, USD… The organization’s by default.'),
  kind: z
    .enum(['once', 'installments', 'recurring'])
    .describe('once (paid at once), installments (the total in monthly parts) or recurring.'),
  bought_on: dayInput.describe(
    'YYYY-MM-DD, the day of the purchase. For a tax, a day of the month it is about.',
  ),
  first_payment_on: dayInput
    .optional()
    .describe(
      "YYYY-MM-DD, the day the first charge (or installment) is paid: a card that already closed pays next month. bought_on by default, or the card bill's due day with card.",
    ),
  card: z
    .string()
    .optional()
    .describe(
      'A card from list_cards (id or name): without first_payment_on, the payment falls on the due day of the bill the purchase goes to.',
    ),
  installments: z.number().int().min(2).max(120).optional().describe('With kind installments.'),
  every: z.enum(['month', 'year']).optional().describe('With kind recurring; month by default.'),
  ends_on: dayInput
    .nullable()
    .optional()
    .describe('With kind recurring: the last day it charges. Null while it goes on.'),
  covers_months: z
    .number()
    .int()
    .min(1)
    .max(120)
    .nullable()
    .optional()
    .describe(
      'With kind once or installments: the months of use the payment covers, from bought_on (an annual plan paid up front: 12). Result by month of use divides it over them. Null: it counts in the month bought. A yearly recurring expense covers its 12 months without it.',
    ),
  owner: z
    .enum(['product', 'products', 'all', 'general', 'ignore'])
    .describe(
      'Who pays it: one product, chosen products, all (the products that existed in the month of each charge), general (the organization’s, no product’s) or ignore (not the company’s: kept, counted nowhere).',
    ),
  split: z
    .enum(['percent', 'equal', 'traffic', 'revenue'])
    .optional()
    .describe(
      'For products and all: percent (products only), equal, traffic (visitors that day) or revenue (revenue that month, good for a tax).',
    ),
  shares: z.array(shareInput).optional().describe('For owner product (one) and products.'),
  vendor: z.string().max(120).optional(),
  category: z
    .enum(EXPENSE_CATEGORIES)
    .optional()
    .describe('tax is a deduction from revenue in Result, not a cost.'),
  tag: z.string().max(80).optional().describe('Free text to add up one delivery across purchases.'),
}

async function draftOf(
  orgId: string,
  input: Record<string, unknown>,
  base?: Expense,
): Promise<ExpenseDraft> {
  const { db } = services()
  const settings = await getOrganizationSettings(db, orgId)
  const currency = String(input.currency ?? base?.currency ?? settings.currency).toUpperCase()
  if (!isCurrency(currency)) throw new Error(`Unknown currency ${currency}.`)
  let amount = base?.amount ?? 0
  if (input.amount !== undefined) {
    const parsed = parseAmount(String(input.amount), digitsOf(currency))
    if (parsed === null || parsed <= 0) throw new Error(PROBLEMS.amount)
    amount = parsed
  }
  let shares = base?.shares.map((s) => ({ projectId: s.projectId, percent: s.percent }))
  if (Array.isArray(input.shares)) {
    shares = []
    for (const s of input.shares as { product: string; percent?: number }[]) {
      const project = await oneProduct(orgId, s.product)
      shares.push({ projectId: project.id, percent: s.percent ?? null })
    }
  }
  const pick = <T>(key: string, fallback: T): T =>
    input[key] === undefined ? fallback : (input[key] as T)
  let cardDue: string | null = null
  if (typeof input.card === 'string' && input.first_payment_on === undefined) {
    const wanted = input.card.trim().toLowerCase()
    const card = (await listCards(db, orgId)).find(
      (c) => c.id === input.card || c.name.toLowerCase() === wanted,
    )
    if (!card) throw new Error('No card with this id or name. See list_cards.')
    const bought = pick('bought_on', base?.boughtOn ?? '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(bought))
      cardDue = cardDueDate(bought, card.closingDay, card.dueDay)
  }
  return {
    description: pick('description', base?.description ?? ''),
    vendor: pick('vendor', base?.vendor ?? ''),
    category: pick('category', base?.category ?? 'other'),
    tag: pick('tag', base?.tag ?? ''),
    amount,
    currency,
    kind: pick('kind', base?.kind ?? 'once'),
    boughtOn: pick('bought_on', base?.boughtOn ?? ''),
    firstPaymentOn: cardDue ?? pick('first_payment_on', base?.firstPaymentOn ?? null),
    installments: pick('installments', base?.installments ?? 1),
    every: pick('every', base?.every ?? 'month'),
    endsOn: pick('ends_on', base?.endsOn ?? null),
    coversMonths: pick('covers_months', base?.coversMonths ?? null),
    owner: pick('owner', base?.owner ?? 'general'),
    split: pick('split', base?.split ?? 'percent'),
    shares: shares ?? [],
  }
}

async function build(orgId: string, draft: ExpenseDraft) {
  const all = await listProjects(services().db, orgId)
  const built = expenseFromDraft(draft, new Set(all.map((p) => p.id)))
  if ('error' in built) throw new Error(PROBLEMS[built.error] ?? built.error)
  return built.input
}

const RECEIPT_ERRORS = {
  notFound: 'No expense with this id. See list_expenses.',
  type: 'Only a PDF or a photo (PNG, JPEG, WebP, HEIC) can be a receipt.',
  size: 'The receipt is over 10 MB.',
  empty: 'The file is empty.',
  noStorage:
    'This Octadash has no file storage set (STORAGE_* on the panel), so it cannot keep receipts.',
} as const

function expenseOut(e: Expense, all: Project[], month?: string) {
  const major = (minor: number) => minor / 10 ** digitsOf(e.currency)
  const span = month ? monthSpan(month) : null
  const charges = span ? expenseCharges(e, 'paid', span.from, span.to) : []
  const sum = (list: { amount: number }[]) => list.reduce((n, c) => n + c.amount, 0)
  const used = span ? sum(expenseCharges(e, 'use', span.from, span.to)) : 0
  const percents = e.shares.reduce((n, s) => n + (s.percent ?? 0), 0)
  return {
    id: e.id,
    description: e.description,
    vendor: e.vendor || null,
    category: e.category,
    tag: e.tag || null,
    amount: major(e.amount),
    currency: e.currency,
    kind: e.kind,
    bought_on: e.boughtOn,
    first_payment_on: e.firstPaymentOn,
    ...(e.kind === 'installments' ? { installments: e.installments } : {}),
    ...(e.kind === 'recurring' ? { every: e.every, ends_on: e.endsOn } : {}),
    ...(e.coversMonths ? { covers_months: e.coversMonths } : {}),
    ...(e.receipt ? { receipt: e.receipt } : {}),
    owner: e.owner,
    ...(e.owner === 'products' || e.owner === 'all' ? { split: e.split } : {}),
    shares: e.shares.map((s) => ({
      product: slugOf(all, s.projectId),
      ...(s.percent !== null ? { percent: s.percent } : {}),
    })),
    ...(e.owner === 'products' && e.split === 'percent' && percents < 100
      ? { toGeneralPercent: 100 - percents }
      : {}),
    ...(span
      ? {
          inMonth: charges.map((c) => ({
            day: c.day,
            amount: major(c.amount),
            ...(c.of ? { installment: c.number, of: c.of } : { charge: c.number }),
          })),
          // By month of use, when it differs from what is paid in the month.
          ...(used !== sum(charges) ? { usedInMonth: major(used) } : {}),
        }
      : {}),
  }
}

const totalsOut = (t: ResultTotals, digits: number) => {
  const major = (minor: number) => Math.round(minor) / 10 ** digits
  return {
    grossRevenue: major(t.gross),
    gatewayFees: major(t.fees),
    tax: major(t.tax),
    ...(t.estimatedMonths > 0 ? { taxEstimatedMonths: t.estimatedMonths } : {}),
    netRevenue: major(t.net),
    costs: major(t.costs),
    result: major(t.result),
    marginPercent: t.margin === null ? null : Math.round(t.margin * 10) / 10,
  }
}

export const EXPENSE_TOOLS: Tool[] = [
  {
    name: 'list_expenses',
    needs: [['costs', 'read']],
    title: 'Expenses typed in',
    description:
      'The expenses people or AI apps typed in (once, installments, recurring), with who pays them. With month, only those charged or bought that month, with the charges of the month. With product, only those that give it a part.',
    input: z.object({
      product: z.string().optional().describe('Product slug or name. Leave out for every expense.'),
      month: monthInput.optional().describe('YYYY-MM'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const expenses = await listExpenses(db, orgId)
      const ids = input.product ? scope.map((p) => p.id) : null
      const month = input.month as string | undefined
      const span = month ? monthSpan(month) : null
      const list = expenses.filter((e) => {
        if (!expenseTouches(e, ids)) return false
        if (!span) return true
        const bought = e.boughtOn >= span.from && e.boughtOn <= span.to
        return (
          bought ||
          expenseCharges(e, 'paid', span.from, span.to).length > 0 ||
          expenseCharges(e, 'use', span.from, span.to).length > 0
        )
      })
      const base = ids?.length === 1 ? `/p/${scope[0]?.slug}` : '/all'
      return {
        expenses: list.map((e) => expenseOut(e, all, month)),
        panel: `${panelUrl(services().env.OCTADASH_URL)}${base}/costs/expenses${month ? `?month=${month}` : ''}`,
      }
    },
  },
  {
    name: 'add_expense',
    needs: [['costs', 'write']],
    title: 'Register an expense',
    description:
      'A purchase, installments or a subscription no integration reads ("Register expense"). Say who pays it: one product, chosen products (by percent, equal parts, traffic or revenue), all products, general (the organization’s) or ignore. A tax paid is category tax, usually owner all with split revenue, bought_on in the month it is about: it replaces that month’s estimate in Result. Ask before guessing an owner.',
    input: z.object({
      ...fields,
      allow_duplicate: z
        .boolean()
        .optional()
        .describe(
          'True to save it although an expense with the same amount, currency and vendor or description was bought within 3 days. Ask the person first.',
        ),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const draft = await draftOf(orgId, input as Record<string, unknown>)
      const expense = await build(orgId, draft)
      if (input.allow_duplicate !== true) {
        const twin = likelyDuplicate(expense, await listExpenses(services().db, orgId))
        if (twin) {
          return {
            error: `Looks like a duplicate of "${twin.description}" bought ${twin.boughtOn} (id ${twin.id}). Not saved: ask the person, then send allow_duplicate true to save it anyway.`,
          }
        }
      }
      const id = await saveExpense(services().db, orgId, expense, { userId })
      const saved = id ? await getExpense(services().db, orgId, id) : null
      const all = await listProjects(services().db, orgId)
      return saved ? { expense: expenseOut(saved, all) } : { error: 'Not saved.' }
    },
  },
  {
    name: 'update_expense',
    needs: [['costs', 'write']],
    title: 'Change an expense',
    description:
      'Changes an expense typed in ("Edit"). What is left out stays; shares, when given, replace the old ones.',
    input: z.object({
      id: z.string().uuid().describe('From list_expenses.'),
      ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])),
    }),
    writes: true,
    async run(input, { orgId, userId }) {
      const { db } = services()
      const base = await getExpense(db, orgId, String(input.id))
      if (!base) throw new Error('No expense with this id. See list_expenses.')
      const draft = await draftOf(orgId, input as Record<string, unknown>, base)
      const expense = await build(orgId, draft)
      await saveExpense(db, orgId, expense, { id: base.id, userId })
      const saved = await getExpense(db, orgId, base.id)
      const all = await listProjects(db, orgId)
      return saved ? { expense: expenseOut(saved, all) } : { error: 'Not saved.' }
    },
  },
  {
    name: 'delete_expense',
    needs: [
      ['costs', 'write'],
      ['costs', 'delete'],
    ],
    title: 'Delete an expense',
    description:
      'Deletes an expense typed in: it leaves every month it counted in. Cannot be undone: confirm with the person first.',
    input: z.object({ id: z.string().uuid().describe('From list_expenses.') }),
    deletes: true,
    async run(input, { orgId }) {
      const deleted = await deleteExpense(services().db, orgId, String(input.id))
      if (!deleted) throw new Error('No expense with this id. See list_expenses.')
      await dropReceiptFile(deleted.receiptKey)
      return { deleted: true }
    },
  },
  {
    name: 'list_cards',
    needs: [['costs', 'read']],
    title: 'Cards',
    description:
      'The credit cards the organization pays with: the day each bill closes and the day it is due. add_expense and update_expense take one as card to date the payment.',
    input: z.object({}),
    async run(_input, { orgId }) {
      return { cards: await listCards(services().db, orgId) }
    },
  },
  {
    name: 'save_card',
    needs: [['costs', 'write']],
    title: 'Add or change a card',
    description:
      'Adds a credit card (Cards on the Expenses page) or, with id, changes it: its name, the day its bill closes (purchases on that day or later go to the next bill) and the day it is due.',
    input: z.object({
      id: z.string().uuid().optional().describe('From list_cards, to change one.'),
      name: z.string().trim().min(1).max(60),
      closing_day: z.number().int().min(1).max(31),
      due_day: z.number().int().min(1).max(31),
    }),
    writes: true,
    async run(input, { orgId }) {
      const id = await saveCard(services().db, orgId, {
        ...(input.id ? { id: String(input.id) } : {}),
        name: String(input.name),
        closingDay: Number(input.closing_day),
        dueDay: Number(input.due_day),
      })
      if (!id) throw new Error('No card with this id. See list_cards.')
      return { id }
    },
  },
  {
    name: 'delete_card',
    needs: [
      ['costs', 'write'],
      ['costs', 'delete'],
    ],
    title: 'Remove a card',
    description: 'Removes a card. Expenses paid with it keep their dates.',
    input: z.object({ id: z.string().uuid().describe('From list_cards.') }),
    deletes: true,
    async run(input, { orgId }) {
      if (!(await deleteCard(services().db, orgId, String(input.id))))
        throw new Error('No card with this id. See list_cards.')
      return { deleted: true }
    },
  },
  {
    name: 'attach_receipt',
    needs: [['costs', 'write']],
    title: 'Attach a receipt',
    description:
      'Attaches a receipt to an expense ("Attach receipt"), replacing the one it had: a PDF or a photo (PNG, JPEG, WebP, HEIC) up to 10 MB, sent as base64. The kind is read from the file itself. People download it on the Expenses page.',
    input: z.object({
      id: z.string().uuid().describe('From list_expenses.'),
      name: z.string().max(200).describe('The file name, such as "invoice-2026-12.pdf".'),
      file_base64: z
        .string()
        .max(Math.ceil((RECEIPT_MAX_BYTES * 4) / 3) + 4)
        .describe('The file, base64-encoded.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const bytes = new Uint8Array(Buffer.from(String(input.file_base64), 'base64'))
      const result = await attachReceipt(orgId, String(input.id), String(input.name), bytes)
      if (result === 'attached') return { attached: true }
      throw new Error(RECEIPT_ERRORS[result])
    },
  },
  {
    name: 'remove_receipt',
    needs: [['costs', 'write']],
    title: 'Remove a receipt',
    description: 'Takes the receipt away from an expense; the expense stays. The file is deleted.',
    input: z.object({ id: z.string().uuid().describe('From list_expenses.') }),
    writes: true,
    async run(input, { orgId }) {
      if (!(await removeReceipt(orgId, String(input.id))))
        throw new Error('No expense with this id. See list_expenses.')
      return { removed: true }
    },
  },
  {
    name: 'result',
    needs: [
      ['money', 'read'],
      ['costs', 'read'],
    ],
    title: 'Result',
    description:
      'What each product earned and spent: gross revenue (less refunds), gateway fees, tax (typed in for the month, else the rate × revenue estimate), net revenue, every cost, result and margin. For the month, the year so far and since the first data. Without product: every product and general (the organization’s expenses). basis use (default) counts each expense in the months it pays for: an annual plan 1/12 a month (covers_months, or a yearly subscription), a purchase without months of use in the month bought. basis paid counts each charge in the month the money goes out (each installment in its month).',
    input: z.object({
      product: z.string().optional().describe('Product slug or name. Leave out for every product.'),
      month: monthInput.optional().describe('YYYY-MM; this month by default.'),
      basis: z
        .enum(['use', 'paid', 'bought'])
        .default(DEFAULT_BASIS)
        .describe('use (months of use, default) or paid (cash). bought is the old name of use.'),
    }),
    async run(input, { orgId }) {
      const { db } = services()
      const { all, scope } = await productsOf(orgId, input.product as string | undefined)
      const settings = await getOrganizationSettings(db, orgId)
      const month =
        (input.month as string | undefined) ?? dayIn(new Date(), settings.timeZone).slice(0, 7)
      const data = await loadResult(
        orgId,
        input.product ? scope.map((p) => p.id) : null,
        month,
        parseBasis(input.basis),
      )
      const digits = digitsOf(data.currency)
      return {
        currency: data.currency,
        month: data.month,
        through: data.through,
        since: data.since,
        basis: data.basis,
        totals: {
          month: totalsOut(data.totals.month, digits),
          year: totalsOut(data.totals.year, digits),
          sinceStart: totalsOut(data.totals.all, digits),
        },
        byProduct: data.rows.map((r) => ({
          product: r.project?.slug ?? 'general',
          month: totalsOut(r.month, digits),
          year: totalsOut(r.year, digits),
          sinceStart: totalsOut(r.all, digits),
        })),
        months: data.series.map((s) => ({
          month: s.month,
          grossRevenue: Math.round(s.gross) / 10 ** digits,
          feesAndTax: Math.round(s.deductions) / 10 ** digits,
          costs: Math.round(s.costs) / 10 ** digits,
          result: Math.round(s.result) / 10 ** digits,
        })),
        taxRates: data.rates.map((r) => ({
          product: r.projectId ? slugOf(all, r.projectId) : null,
          percent: r.percent,
        })),
        ...(data.pace
          ? {
              pace: {
                closedMonths: data.pace.months,
                grossRevenue: data.pace.gross / 10 ** digits,
                feesAndTax: data.pace.deductions / 10 ** digits,
                costs: data.pace.costs / 10 ** digits,
                result: data.pace.result / 10 ** digits,
                burn: data.pace.burn === null ? null : data.pace.burn / 10 ** digits,
                breakEvenRevenue:
                  data.pace.breakEven === null ? null : data.pace.breakEven / 10 ** digits,
                revenueMissing: data.pace.gap === null ? null : data.pace.gap / 10 ** digits,
              },
            }
          : {}),
        ...(data.cash
          ? {
              cash: {
                amount: data.cash.amount === null ? null : data.cash.amount / 10 ** digits,
                typed: {
                  amount: data.cash.typed.amount / 10 ** digitsOf(data.cash.typed.currency),
                  currency: data.cash.typed.currency,
                },
                onDay: data.cash.onDay,
                runwayMonths: data.cash.runway
                  ? Math.round(data.cash.runway.months * 10) / 10
                  : null,
                runsOutAround: data.cash.runway?.until ?? null,
              },
            }
          : {}),
        ...(data.unconverted.length > 0 ? { noRateFor: data.unconverted } : {}),
        ...(data.complete ? {} : { incomplete: true }),
      }
    },
  },
  {
    name: 'set_cash_balance',
    needs: [['costs', 'write']],
    title: 'Set the cash',
    description:
      'What the organization has in cash (bank and gateways) on a day, in its currency, for runway in result. Octadash reads no bank: use the number the person gives. Each one is kept; the newest day counts. day defaults to today and cannot be later.',
    input: z.object({
      amount: z.number().min(0).describe('In the organization currency, major units (1234.56).'),
      day: dayInput.optional().describe('YYYY-MM-DD the balance is from; today by default.'),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const { currency, timeZone } = await getOrganizationSettings(db, orgId)
      const today = dayIn(new Date(), timeZone)
      const day = (input.day as string | undefined) ?? today
      if (day > today) throw new Error('day is later than today.')
      const digits = digitsOf(currency)
      const saved = await addCashBalance(db, {
        orgId,
        amount: Math.round((input.amount as number) * 10 ** digits),
        currency,
        onDay: day,
      })
      return { cash: saved.amount / 10 ** digits, currency, day: saved.onDay }
    },
  },
  {
    name: 'set_tax_rate',
    needs: [['costs', 'write']],
    title: 'Set the tax rate',
    description:
      'The percent of revenue the organization pays in tax (no product), or a product’s own (Paddle and app stores pay it: 0). Result estimates the tax with it until the tax paid for the month is registered as an expense of category tax. percent null removes it. Octadash never works a rate out: use the number the person gives.',
    input: z.object({
      product: z
        .string()
        .optional()
        .describe('Product slug or name. Leave out for the organization.'),
      percent: z.number().min(0).max(100).nullable(),
    }),
    writes: true,
    async run(input, { orgId }) {
      const { db } = services()
      const project = input.product ? await oneProduct(orgId, String(input.product)) : null
      await setTaxRate(db, orgId, project?.id ?? null, (input.percent as number | null) ?? null)
      const [rates, all] = await Promise.all([listTaxRates(db, orgId), listProjects(db, orgId)])
      return {
        taxRates: rates.map((r) => ({
          product: r.projectId ? slugOf(all, r.projectId) : null,
          percent: r.percent,
        })),
      }
    },
  },
]
