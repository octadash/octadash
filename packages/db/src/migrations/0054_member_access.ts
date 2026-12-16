import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Which products a member or a viewer sees.
 *
 * - `member_access`: one row per person limited to some products and groups.
 *   No row: every product (owners and admins always see every product). The
 *   ids are arrays rather than one row per product, so deleting a product or a
 *   group never turns a limited person into one who sees everything: a missing
 *   id simply matches nothing. A group counts with the products it has now.
 * - `invitation_access`: the same choice made when inviting, copied to
 *   `member_access` before the invited person joins.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table member_access (
      org_id uuid not null,
      user_id uuid not null,
      project_ids uuid[] not null default '{}',
      group_ids uuid[] not null default '{}',
      updated_at timestamptz not null default now(),
      primary key (org_id, user_id)
    )`.execute(db)
  await sql`
    create table invitation_access (
      invitation_id uuid primary key,
      org_id uuid not null,
      project_ids uuid[] not null default '{}',
      group_ids uuid[] not null default '{}'
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table invitation_access`.execute(db)
  await sql`drop table member_access`.execute(db)
}
