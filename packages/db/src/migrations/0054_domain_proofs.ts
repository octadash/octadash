import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `domain_proof`: an organization proving a domain is its own, before any
 * check that sends more than a visitor would (exposed files, open ports).
 * `token` goes in a DNS TXT record at `_octadash.<domain>`; the worker looks
 * for it every few minutes while it is pending and once a day after, and a
 * record taken away undoes the proof. On an install without open sign-up the
 * owner may confirm instead (`method` owner, `confirmed_by`): every account
 * there is the owner's or invited.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table domain_proof (
      id uuid primary key,
      org_id uuid not null,
      domain text not null check (length(domain) between 1 and 253),
      token text not null check (length(token) between 16 and 100),
      method text check (method in ('dns', 'owner')),
      verified_at timestamptz,
      confirmed_by text,
      checked_at timestamptz,
      created_at timestamptz not null default now(),
      unique (org_id, domain)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table domain_proof`.execute(db)
}
