import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The organization's credit cards: the day each bill closes and the day it is
 * due, so a purchase gets the date it is really paid as its first payment.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`create table payment_card (
    id uuid primary key,
    org_id uuid not null,
    name text not null check (char_length(name) between 1 and 60),
    closing_day smallint not null check (closing_day between 1 and 31),
    due_day smallint not null check (due_day between 1 and 31),
    created_at timestamptz not null default now()
  )`.execute(db)
  await sql`create index payment_card_org on payment_card (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table payment_card`.execute(db)
}
