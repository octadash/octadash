import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addCashBalance, listCashBalances } from './cash'
import { createDb } from './client'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000053c1'

describe.skipIf(!url)('cash balances (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('cash_balance').where('org_id', '=', org).execute()
  })
  afterAll(async () => {
    await db.deleteFrom('cash_balance').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('keeps every balance and lists the newest day first', async () => {
    await addCashBalance(db, { orgId: org, amount: 1_000_00, currency: 'brl', onDay: '2026-11-30' })
    const saved = await addCashBalance(db, {
      orgId: org,
      amount: 2_500_00,
      currency: 'BRL',
      onDay: '2026-12-15',
      createdBy: 'user_1',
    })
    expect(saved).toMatchObject({ amount: 2_500_00, currency: 'BRL', onDay: '2026-12-15' })
    const list = await listCashBalances(db, org)
    expect(list.map((b) => [b.onDay, b.amount, b.currency])).toEqual([
      ['2026-12-15', 2_500_00, 'BRL'],
      ['2026-11-30', 1_000_00, 'BRL'],
    ])
    expect(await listCashBalances(db, org, 1)).toHaveLength(1)
  })
})
