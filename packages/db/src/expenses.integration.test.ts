import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import {
  deleteCard,
  deleteExpense,
  type ExpenseInput,
  getExpense,
  getExpenseReceipt,
  listCards,
  listExpenses,
  listTaxRates,
  saveCard,
  saveExpense,
  setExpenseReceipt,
  setTaxRate,
} from './expenses'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL
describe.skipIf(!url)('expenses in Postgres', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const orgId = randomUUID()
  const other = randomUUID()
  const a = randomUUID()
  const b = randomUUID()
  const input: ExpenseInput = {
    description: 'Cloud server',
    vendor: 'Host',
    category: 'infra',
    tag: '',
    amount: 10000,
    currency: 'brl',
    kind: 'recurring',
    boughtOn: '2026-11-01',
    firstPaymentOn: '2026-11-05',
    installments: 1,
    every: 'month',
    endsOn: null,
    coversMonths: null,
    owner: 'products',
    split: 'percent',
    shares: [
      { projectId: a, percent: 20 },
      { projectId: b, percent: 10 },
    ],
  }

  beforeAll(async () => {
    await migrateToLatest(db)
  })
  afterAll(async () => {
    await db.deleteFrom('expense').where('org_id', 'in', [orgId, other]).execute()
    await db.deleteFrom('tax_rate').where('org_id', 'in', [orgId, other]).execute()
    await pool.end()
  })

  it('saves an expense with its shares and changes it', async () => {
    const id = await saveExpense(db, orgId, input, { userId: null })
    expect(id).toBeTruthy()
    const saved = await getExpense(db, orgId, id ?? '')
    expect(saved).toMatchObject({
      description: 'Cloud server',
      currency: 'BRL',
      firstPaymentOn: '2026-11-05',
      endsOn: null,
      owner: 'products',
    })
    expect(saved?.shares).toHaveLength(2)
    expect(saved?.shares.find((s) => s.projectId === a)?.percent).toBe(20)

    const changed = await saveExpense(
      db,
      orgId,
      { ...input, owner: 'general', shares: [], endsOn: '2027-01-31' },
      { id: id ?? '' },
    )
    expect(changed).toBe(id)
    const again = await getExpense(db, orgId, id ?? '')
    expect(again?.shares).toEqual([])
    expect(again?.endsOn).toBe('2027-01-31')
    expect(again?.coversMonths).toBeNull()

    await saveExpense(
      db,
      orgId,
      { ...input, kind: 'once', coversMonths: 12, endsOn: null },
      { id: id ?? '' },
    )
    expect((await getExpense(db, orgId, id ?? ''))?.coversMonths).toBe(12)

    expect(await saveExpense(db, other, input, { id: id ?? '' })).toBeNull()
    expect(await listExpenses(db, other)).toEqual([])
    const receipt = { key: 'receipts/x/1', name: 'nota.pdf', type: 'application/pdf', bytes: 900 }
    expect(await setExpenseReceipt(db, other, id ?? '', receipt)).toBe(false)
    expect(await setExpenseReceipt(db, orgId, id ?? '', receipt)).toEqual({ replaced: null })
    expect((await getExpense(db, orgId, id ?? ''))?.receipt).toEqual({
      name: 'nota.pdf',
      type: 'application/pdf',
      bytes: 900,
    })
    expect(await getExpenseReceipt(db, other, id ?? '')).toBeNull()
    expect(
      await setExpenseReceipt(db, orgId, id ?? '', { ...receipt, key: 'receipts/x/2' }),
    ).toEqual({ replaced: 'receipts/x/1' })
    expect((await getExpenseReceipt(db, orgId, id ?? ''))?.key).toBe('receipts/x/2')

    expect(await deleteExpense(db, other, id ?? '')).toBe(false)
    // Deleting tells which file to delete from storage.
    expect(await deleteExpense(db, orgId, id ?? '')).toEqual({ receiptKey: 'receipts/x/2' })
    expect(await listExpenses(db, orgId)).toEqual([])
  })

  it('keeps the cards of each organization', async () => {
    const id = await saveCard(db, orgId, { name: 'Visa', closingDay: 5, dueDay: 12 })
    expect(await listCards(db, orgId)).toEqual([{ id, name: 'Visa', closingDay: 5, dueDay: 12 }])
    expect(await listCards(db, other)).toEqual([])
    expect(
      await saveCard(db, other, { id: id ?? '', name: 'X', closingDay: 1, dueDay: 2 }),
    ).toBeNull()
    await saveCard(db, orgId, { id: id ?? '', name: 'Visa Gold', closingDay: 25, dueDay: 5 })
    expect((await listCards(db, orgId))[0]?.closingDay).toBe(25)
    expect(await deleteCard(db, other, id ?? '')).toBe(false)
    expect(await deleteCard(db, orgId, id ?? '')).toBe(true)
  })

  it('keeps the organization rate and product overrides', async () => {
    await setTaxRate(db, orgId, null, 6)
    await setTaxRate(db, orgId, a, 0)
    await setTaxRate(db, orgId, null, 8.5)
    expect(await listTaxRates(db, orgId)).toEqual([
      { projectId: null, percent: 8.5 },
      { projectId: a, percent: 0 },
    ])
    await setTaxRate(db, orgId, a, null)
    expect(await listTaxRates(db, orgId)).toEqual([{ projectId: null, percent: 8.5 }])
  })
})
