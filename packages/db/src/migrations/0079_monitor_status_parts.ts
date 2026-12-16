import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Provider status monitors can watch only the parts of the page the product
 * uses ("Group › Name", as the page lists them): a provider down for a part
 * the product does not use is not this product's outage. Empty watches the
 * whole page.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table monitor add column status_parts text[] not null default '{}'
    check (cardinality(status_parts) <= 50)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table monitor drop column status_parts`.execute(db)
}
