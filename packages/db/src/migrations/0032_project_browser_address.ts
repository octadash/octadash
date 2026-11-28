import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * A product's own address for the browser script (optional): a subdomain of
 * the product pointed at the ingest, or a path its app proxies to it. The
 * panel and the docs show the script tag with it, so ad blockers that block
 * analytics domains by name do not drop the product's data. Checked before
 * it is saved.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column browser_address text`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column browser_address`.execute(db)
}
