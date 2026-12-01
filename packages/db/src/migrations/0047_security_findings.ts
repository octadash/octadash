import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `security_finding`: a security problem found on a product, kept until it is
 * fixed or accepted. One row per product, check and asset (a domain or an
 * address): a check that finds the same problem again only moves `last_seen_at`.
 * `resolved` when a later run no longer finds it, `reopened` when it comes
 * back after that, `accepted` when someone decided to live with it (with the
 * reason), which no run changes. `security_run` says when each product's
 * checks last ran, so the worker spreads them over the day and checks a new
 * product within minutes.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table security_finding (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      monitor_id uuid references monitor (id) on delete set null,
      "check" text not null check (length("check") between 1 and 80),
      asset text not null check (length(asset) between 1 and 500),
      severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
      state text not null default 'open'
        check (state in ('open', 'resolved', 'reopened', 'accepted')),
      detail jsonb not null default '{}',
      accepted_reason text check (length(accepted_reason) <= 1000),
      accepted_by text,
      first_seen_at timestamptz not null,
      last_seen_at timestamptz not null,
      resolved_at timestamptz,
      updated_at timestamptz not null default now(),
      unique (project_id, "check", asset)
    )`.execute(db)
  await sql`create index security_finding_org on security_finding (org_id, state)`.execute(db)
  await sql`
    create table security_run (
      project_id uuid primary key references project (id) on delete cascade,
      checked_at timestamptz not null
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table security_run`.execute(db)
  await sql`drop table security_finding`.execute(db)
}
