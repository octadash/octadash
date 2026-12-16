import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Whether a product's browser script captures clicks: the most clicked
 * controls of each page, rage clicks and dead clicks. Off by default; the
 * ingest tells the script on the answer to a page view.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column click_capture boolean not null default false`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column click_capture`.execute(db)
}
