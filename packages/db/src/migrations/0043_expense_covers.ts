import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `expense.covers_months`: how many months a purchase pays for, from the day
 * bought. An annual plan paid up front covers 12, so the Result "by month of
 * use" shows 1/12 of it in each month and not the whole plan in one. Null:
 * the purchase counts in the month bought. Subscriptions leave it null: a
 * yearly one covers its 12 months by itself.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table expense add column covers_months smallint
    check (covers_months is null or covers_months between 1 and 120)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table expense drop column covers_months`.execute(db)
}
