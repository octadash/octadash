import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * SCIM: the company's directory (Okta, Microsoft Entra, Google...) creates
 * and removes people in an organization with a bearer token.
 *
 * - `scim_token`: one token per organization, kept as a SHA-256 digest; a new
 *   one replaces the old. Better Auth's SCIM plugin keeps the people and
 *   groups it receives in its own `auth_scim_*` tables.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table scim_token (
      id uuid primary key,
      org_id uuid not null unique,
      token_hash text not null unique,
      hint text not null,
      created_by uuid,
      created_at timestamptz not null default now(),
      last_used_at timestamptz
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table scim_token`.execute(db)
}
