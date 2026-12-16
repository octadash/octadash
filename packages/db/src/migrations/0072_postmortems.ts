import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Post-incident reviews.
 *
 * - `postmortem`: one per incident, written by people after it ends: what
 *   happened, the impact, the cause, what fixed it and what to do so it does
 *   not happen again. The timeline is not copied: it is read from the
 *   incident's own record, which never changes. It moves from draft to review
 *   to done, and done keeps who reviewed it.
 * - `incident_explanation.purpose`: the same AI call record also keeps the
 *   drafts the AI wrote for a post-mortem, so their cost is counted the same
 *   way as an explanation's.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table postmortem (
      incident_id uuid primary key,
      org_id uuid not null,
      status text not null default 'draft' check (status in ('draft', 'review', 'done')),
      summary text not null default '',
      impact text not null default '',
      cause text not null default '',
      resolution text not null default '',
      actions jsonb not null default '[]',
      created_by text,
      updated_by text,
      reviewed_by text,
      reviewed_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index postmortem_org on postmortem (org_id, status)`.execute(db)
  await sql`alter table incident_explanation
    add column purpose text not null default 'explain' check (purpose in ('explain', 'postmortem'))`.execute(
    db,
  )
}

export async function down(db: AnyDb): Promise<void> {
  await sql`delete from incident_explanation where purpose = 'postmortem'`.execute(db)
  await sql`alter table incident_explanation drop column purpose`.execute(db)
  await sql`drop table postmortem`.execute(db)
}
