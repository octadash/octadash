import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `uptime_location`: the other places that check this install's monitors (a
 * probe on another server, in another city or cloud). Like the outside
 * watcher, they belong to the install, not to an organization: one probe
 * checks every monitor. The probe's token is stored as a hash; the panel shows
 * it once.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table uptime_location (
      id uuid primary key,
      name text not null check (length(name) between 1 and 60),
      token_hash text not null unique,
      prefix text not null,
      created_by text,
      created_at timestamptz not null default now()
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table uptime_location`.execute(db)
}
