import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from './client'

/** Cash the organization had on a day, as someone typed it. */
export interface CashBalance {
  id: string
  /** Minor units of `currency`. */
  amount: number
  currency: string
  /** "2026-12-16". */
  onDay: string
  createdBy: string
  createdAt: Date
}

/** The balances typed in, newest day first (the first one counts). */
export async function listCashBalances(db: Db, orgId: string, limit = 12): Promise<CashBalance[]> {
  const rows = await db
    .selectFrom('cash_balance')
    .select([
      'id',
      'amount',
      'currency',
      sql<string>`to_char(on_day, 'YYYY-MM-DD')`.as('on_day'),
      'created_by',
      'created_at',
    ])
    .where('org_id', '=', orgId)
    .orderBy('on_day', 'desc')
    .orderBy('created_at', 'desc')
    .limit(limit)
    .execute()
  return rows.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    currency: r.currency,
    onDay: r.on_day,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

/** Keeps a balance; the ones before stay, for history. */
export async function addCashBalance(
  db: Db,
  input: { orgId: string; amount: number; currency: string; onDay: string; createdBy?: string },
): Promise<CashBalance> {
  const row = {
    id: randomUUID(),
    org_id: input.orgId,
    amount: Math.max(0, Math.round(input.amount)),
    currency: input.currency.toUpperCase(),
    on_day: input.onDay,
    created_by: input.createdBy ?? '',
  }
  const saved = await db
    .insertInto('cash_balance')
    .values(row)
    .returning('created_at')
    .executeTakeFirstOrThrow()
  return {
    id: row.id,
    amount: row.amount,
    currency: row.currency,
    onDay: row.on_day,
    createdBy: row.created_by,
    createdAt: saved.created_at,
  }
}
