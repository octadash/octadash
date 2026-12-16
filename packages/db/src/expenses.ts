import { uuidv7 } from '@octadash/core'
import { sql } from 'kysely'
import type { Db } from './client'
import {
  EXPENSE_CATEGORIES,
  EXPENSE_KINDS,
  EXPENSE_OWNERS,
  EXPENSE_SPLITS,
  type Expense,
  type ExpenseCategory,
  type ExpenseInput,
  type ExpenseKind,
  type ExpenseOwner,
  type ExpenseReceipt,
  type ExpenseShare,
  type ExpenseSplit,
  type PaymentCard,
  type TaxRate,
} from './expense-rules'

export * from './expense-rules'

/**
 * Spend typed in by a person or their AI app (see migrations 0042 and 0043): a tool
 * bought once, a purchase in installments, a subscription no integration
 * reports. Each one says who pays it: one product, chosen products, every
 * product, the organization (general) or nobody (ignored).
 */

const rowShares = (input: ExpenseInput): ExpenseShare[] => {
  if (input.owner === 'product')
    return input.shares.slice(0, 1).map((s) => ({ projectId: s.projectId, percent: null }))
  if (input.owner !== 'products') return []
  return input.shares.map((s) => ({
    projectId: s.projectId,
    percent: input.split === 'percent' ? s.percent : null,
  }))
}

/** Creates an expense, or changes the one with `id`. Null when `id` is not this organization's. */
export async function saveExpense(
  db: Db,
  orgId: string,
  input: ExpenseInput,
  options: { id?: string; userId?: string | null } = {},
): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    let id = options.id
    const recurring = input.kind === 'recurring'
    const base = {
      description: input.description.trim().slice(0, 200),
      vendor: input.vendor.trim().slice(0, 120),
      category: input.category,
      tag: input.tag.trim().slice(0, 80),
      amount: Math.round(input.amount),
      currency: input.currency.toUpperCase(),
      kind: input.kind,
      bought_on: input.boughtOn,
      first_payment_on: input.firstPaymentOn,
      installments: input.kind === 'installments' ? input.installments : 1,
      every: recurring ? input.every : 'month',
      ends_on: recurring ? input.endsOn : null,
      covers_months: recurring || !input.coversMonths ? null : input.coversMonths,
      owner: input.owner,
      split: input.owner === 'products' || input.owner === 'all' ? input.split : 'percent',
      updated_by: options.userId ?? null,
      updated_at: new Date(),
    }
    if (id) {
      const updated = await trx
        .updateTable('expense')
        .set(base)
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .executeTakeFirst()
      if (!updated.numUpdatedRows) return null
      await trx.deleteFrom('expense_share').where('expense_id', '=', id).execute()
    } else {
      id = uuidv7()
      await trx
        .insertInto('expense')
        .values({ id, org_id: orgId, created_by: options.userId ?? null, ...base })
        .execute()
    }
    const shares = rowShares(input)
    if (shares.length > 0)
      await trx
        .insertInto('expense_share')
        .values(
          shares.map((s) => ({
            expense_id: id,
            project_id: s.projectId,
            org_id: orgId,
            percent: s.percent,
          })),
        )
        .execute()
    return id
  })
}

/** False when `id` is not this organization's; else the receipt's key to delete from storage. */
export async function deleteExpense(
  db: Db,
  orgId: string,
  id: string,
): Promise<false | { receiptKey: string | null }> {
  const deleted = await db
    .deleteFrom('expense')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning('receipt_key')
    .executeTakeFirst()
  return deleted ? { receiptKey: deleted.receipt_key } : false
}

/**
 * Attaches a receipt to an expense (null takes it away). Returns the key of the
 * receipt it replaced, to delete from storage, or false when `id` is not this
 * organization's.
 */
export async function setExpenseReceipt(
  db: Db,
  orgId: string,
  id: string,
  receipt: (ExpenseReceipt & { key: string }) | null,
): Promise<false | { replaced: string | null }> {
  return db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('expense')
      .select('receipt_key')
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst()
    if (!before) return false
    await trx
      .updateTable('expense')
      .set({
        receipt_key: receipt?.key ?? null,
        receipt_name: receipt?.name ?? null,
        receipt_type: receipt?.type ?? null,
        receipt_bytes: receipt?.bytes ?? null,
      })
      .where('org_id', '=', orgId)
      .where('id', '=', id)
      .execute()
    return { replaced: before.receipt_key }
  })
}

/** Where an expense's receipt is in the file storage, with its name and type. */
export async function getExpenseReceipt(
  db: Db,
  orgId: string,
  id: string,
): Promise<(ExpenseReceipt & { key: string }) | null> {
  const row = await db
    .selectFrom('expense')
    .select(['receipt_key', 'receipt_name', 'receipt_type', 'receipt_bytes'])
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row?.receipt_key) return null
  return {
    key: row.receipt_key,
    name: row.receipt_name ?? 'receipt',
    type: row.receipt_type ?? 'application/octet-stream',
    bytes: Number(row.receipt_bytes ?? 0),
  }
}

const asKind = (v: string): ExpenseKind =>
  (EXPENSE_KINDS as readonly string[]).includes(v) ? (v as ExpenseKind) : 'once'
const asOwner = (v: string): ExpenseOwner =>
  (EXPENSE_OWNERS as readonly string[]).includes(v) ? (v as ExpenseOwner) : 'general'
const asSplit = (v: string): ExpenseSplit =>
  (EXPENSE_SPLITS as readonly string[]).includes(v) ? (v as ExpenseSplit) : 'percent'
const asCategory = (v: string): ExpenseCategory =>
  (EXPENSE_CATEGORIES as readonly string[]).includes(v) ? (v as ExpenseCategory) : 'other'

/** An organization's expenses with their shares, newest purchase first. `id` reads one. */
export async function listExpenses(
  db: Db,
  orgId: string,
  options: { id?: string } = {},
): Promise<Expense[]> {
  let rows = db
    .selectFrom('expense')
    .select([
      'id',
      'org_id',
      'description',
      'vendor',
      'category',
      'tag',
      'amount',
      'currency',
      'kind',
      sql<string>`to_char(bought_on, 'YYYY-MM-DD')`.as('bought_on'),
      sql<string>`to_char(first_payment_on, 'YYYY-MM-DD')`.as('first_payment_on'),
      'installments',
      'every',
      sql<string | null>`to_char(ends_on, 'YYYY-MM-DD')`.as('ends_on'),
      'covers_months',
      'owner',
      'split',
      'created_by',
      'created_at',
      'updated_at',
      'receipt_name',
      'receipt_type',
      'receipt_bytes',
    ])
    .where('org_id', '=', orgId)
  let shares = db
    .selectFrom('expense_share')
    .select(['expense_id', 'project_id', 'percent'])
    .where('org_id', '=', orgId)
  if (options.id) {
    rows = rows.where('id', '=', options.id)
    shares = shares.where('expense_id', '=', options.id)
  }
  const [list, parts] = await Promise.all([
    rows.orderBy('bought_on', 'desc').orderBy('created_at', 'desc').execute(),
    shares.orderBy('expense_id').orderBy('project_id').execute(),
  ])
  const byExpense = new Map<string, ExpenseShare[]>()
  for (const s of parts) {
    const found = byExpense.get(s.expense_id) ?? []
    found.push({ projectId: s.project_id, percent: s.percent === null ? null : Number(s.percent) })
    byExpense.set(s.expense_id, found)
  }
  return list.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    description: r.description,
    vendor: r.vendor,
    category: asCategory(r.category),
    tag: r.tag,
    amount: Number(r.amount),
    currency: r.currency,
    kind: asKind(r.kind),
    boughtOn: r.bought_on,
    firstPaymentOn: r.first_payment_on,
    installments: Number(r.installments),
    every: r.every === 'year' ? 'year' : 'month',
    endsOn: r.ends_on,
    coversMonths: r.covers_months === null ? null : Number(r.covers_months),
    owner: asOwner(r.owner),
    split: asSplit(r.split),
    shares: byExpense.get(r.id) ?? [],
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    receipt:
      r.receipt_name === null
        ? null
        : {
            name: r.receipt_name,
            type: r.receipt_type ?? 'application/octet-stream',
            bytes: Number(r.receipt_bytes ?? 0),
          },
  }))
}

export async function getExpense(db: Db, orgId: string, id: string): Promise<Expense | null> {
  const [found] = await listExpenses(db, orgId, { id })
  return found ?? null
}

export async function listTaxRates(db: Db, orgId: string): Promise<TaxRate[]> {
  const rows = await db
    .selectFrom('tax_rate')
    .select(['project_key', 'percent'])
    .where('org_id', '=', orgId)
    .orderBy('project_key')
    .execute()
  return rows.map((r) => ({ projectId: r.project_key || null, percent: Number(r.percent) }))
}

/** Sets the organization's rate (`projectId` null) or a product's; `percent` null removes it. */
export async function setTaxRate(
  db: Db,
  orgId: string,
  projectId: string | null,
  percent: number | null,
) {
  const key = projectId ?? ''
  if (percent === null) {
    await db
      .deleteFrom('tax_rate')
      .where('org_id', '=', orgId)
      .where('project_key', '=', key)
      .execute()
    return
  }
  const value = Math.max(0, Math.min(100, percent))
  await db
    .insertInto('tax_rate')
    .values({ org_id: orgId, project_key: key, percent: value })
    .onConflict((oc) =>
      oc.columns(['org_id', 'project_key']).doUpdateSet({ percent: value, updated_at: new Date() }),
    )
    .execute()
}

/** The organization's cards, by name. */
export async function listCards(db: Db, orgId: string): Promise<PaymentCard[]> {
  const rows = await db
    .selectFrom('payment_card')
    .select(['id', 'name', 'closing_day', 'due_day'])
    .where('org_id', '=', orgId)
    .orderBy('name')
    .execute()
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    closingDay: Number(r.closing_day),
    dueDay: Number(r.due_day),
  }))
}

/** Adds a card, or changes the one with `id`. Null when `id` is not this organization's. */
export async function saveCard(
  db: Db,
  orgId: string,
  card: { id?: string; name: string; closingDay: number; dueDay: number },
): Promise<string | null> {
  const values = {
    name: card.name.trim().slice(0, 60),
    closing_day: card.closingDay,
    due_day: card.dueDay,
  }
  if (card.id) {
    const updated = await db
      .updateTable('payment_card')
      .set(values)
      .where('org_id', '=', orgId)
      .where('id', '=', card.id)
      .executeTakeFirst()
    return updated.numUpdatedRows ? card.id : null
  }
  const id = uuidv7()
  await db
    .insertInto('payment_card')
    .values({ id, org_id: orgId, ...values })
    .execute()
  return id
}

export async function deleteCard(db: Db, orgId: string, id: string): Promise<boolean> {
  const deleted = await db
    .deleteFrom('payment_card')
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst()
  return Number(deleted.numDeletedRows) > 0
}
