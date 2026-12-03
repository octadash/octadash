import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `overview_cards`: the number cards each person chose for the top of the
 * Overview, in order, per organization. No row: every card, in the default
 * order. The card names are checked by the panel, so a card added later needs
 * no migration.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table overview_cards (
      org_id uuid not null,
      user_id uuid not null,
      cards text[] not null check (cardinality(cards) between 1 and 100),
      updated_at timestamptz not null default now(),
      primary key (org_id, user_id)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table overview_cards`.execute(db)
}
