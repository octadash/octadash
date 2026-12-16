import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Activation and inactivity per product: the event that means someone got
 * value (null: none chosen yet, so no activation rate), and the days without
 * any event after which a person counts as inactive (14 by default).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column activation_event text`.execute(db)
  await sql`alter table project add column inactive_days smallint not null default 14
    check (inactive_days between 1 and 90)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column inactive_days`.execute(db)
  await sql`alter table project drop column activation_event`.execute(db)
}
