import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Limits by area as well as by product.
 *
 * - `areas`: the areas a member or a viewer opens (uptime, security, traffic,
 *   usage, errors, money, costs, logs). Null: every area, which is what every
 *   row written before this migration means.
 * - `all_products`: the row limits areas only, so the person keeps every
 *   product, new ones too. Before this, a row always meant "only these
 *   products".
 *
 * The same two columns on `invitation_access`, copied when the person joins.
 */
export async function up(db: AnyDb): Promise<void> {
  for (const table of ['member_access', 'invitation_access']) {
    await sql`
      alter table ${sql.table(table)}
        add column all_products boolean not null default false,
        add column areas text[]`.execute(db)
  }
}

export async function down(db: AnyDb): Promise<void> {
  for (const table of ['member_access', 'invitation_access']) {
    await sql`
      alter table ${sql.table(table)}
        drop column all_products,
        drop column areas`.execute(db)
  }
}
