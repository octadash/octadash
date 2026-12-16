import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `export_destination`: where an organization's raw data goes on its own, as
 * it arrives (continuous export): a webhook that takes batches of rows, or an
 * S3-compatible bucket that takes one compressed file per run. `kinds` are
 * EXPORT_KINDS names; `project_ids` null sends every product, today's and
 * tomorrow's. `config` holds what is not secret (the address, the bucket);
 * `secrets` each secret encrypted with OCTADASH_SECRET, as a channel does.
 * `positions` holds, per kind, the `inserted_at` of the last row sent
 * (ClickHouse text, kept exact), so a run that fails sends the same rows again
 * and nothing is skipped.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table export_destination (
      id uuid primary key,
      org_id uuid not null,
      name text not null check (length(name) between 1 and 80),
      type text not null check (type in ('webhook', 's3')),
      kinds text[] not null check (cardinality(kinds) > 0),
      project_ids uuid[],
      format text not null default 'ndjson' check (format in ('ndjson', 'csv')),
      every_minutes integer not null check (every_minutes in (5, 60, 1440)),
      config jsonb not null default '{}',
      secrets jsonb not null default '{}',
      enabled boolean not null default true,
      positions jsonb not null default '{}',
      last_run_at timestamptz,
      last_sent_at timestamptz,
      last_error text,
      failing_since timestamptz,
      rows_sent bigint not null default 0,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index export_destination_org_idx on export_destination (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table export_destination`.execute(db)
}
