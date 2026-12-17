import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Cash the organization has, as someone typed it on a day, for runway on the
 * Result page. Octadash reads no bank: the balance is typed in (panel or
 * MCP). Every one typed is kept, newest counts, so runway can be compared
 * over time. `amount` is in minor units of `currency`.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table cash_balance (
      id uuid primary key,
      org_id uuid not null,
      amount bigint not null check (amount >= 0),
      currency text not null check (length(currency) = 3),
      on_day date not null,
      created_by text not null default '',
      created_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index cash_balance_org on cash_balance (org_id, on_day desc, created_at desc)`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table cash_balance`.execute(db)
}
