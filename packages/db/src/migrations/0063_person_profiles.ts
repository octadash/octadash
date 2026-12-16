import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Whether a product keeps person profiles: the properties its app sends about
 * each person (`$set`, `$set_once`) and a timeline per person. Off by default;
 * off, the ingest keeps nothing about a person but the hash of their id.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table project add column person_profiles boolean not null default false`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table project drop column person_profiles`.execute(db)
}
