import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `seo_finding`: what the daily SEO checks found on a product's sites (robots
 * and sitemap, noindex, canonical, title and description, Open Graph,
 * structured data, broken links), with the same life as a security finding:
 * open, resolved, reopened, or set aside with a reason (`accepted`).
 * `seo_run` says when each product's sites were last read, so the worker
 * spreads them over the day.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table seo_finding (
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
  await sql`create index seo_finding_org on seo_finding (org_id, state)`.execute(db)
  await sql`
    create table seo_run (
      project_id uuid primary key references project (id) on delete cascade,
      checked_at timestamptz not null
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table seo_run`.execute(db)
  await sql`drop table seo_finding`.execute(db)
}
