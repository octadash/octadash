import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * A receipt attached to an expense: the file lives in the file storage under
 * `receipts/<org>/<expense>/`, outside `files/`, so the retention of received
 * files never deletes it. The row keeps its key, name, type and size.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table expense
    add column receipt_key text,
    add column receipt_name text,
    add column receipt_type text,
    add column receipt_bytes integer check (receipt_bytes >= 0)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table expense
    drop column receipt_key,
    drop column receipt_name,
    drop column receipt_type,
    drop column receipt_bytes`.execute(db)
}
