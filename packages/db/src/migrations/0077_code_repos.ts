import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Repositories, for vulnerable dependencies. A `code_host` is one read-only
 * token of a code host (GitHub) the organization added; `code_repo` is each
 * repository that token reaches, with the product a person gave it (none
 * until then: Octadash never guesses) or set aside, and what the last read
 * of its lockfiles found.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table code_host (
      id uuid primary key,
      org_id uuid not null,
      kind text not null check (kind in ('github')),
      name text not null,
      secret text not null,
      key_hint text not null default '',
      status text not null default 'ok' check (status in ('ok', 'failing')),
      last_error text,
      synced_at timestamptz,
      created_by text not null default '',
      created_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index code_host_org on code_host (org_id)`.execute(db)
  await sql`
    create table code_repo (
      id uuid primary key,
      org_id uuid not null,
      host_id uuid not null references code_host (id) on delete cascade,
      full_name text not null,
      default_branch text not null default 'main',
      private boolean not null default true,
      project_id uuid references project (id) on delete set null,
      ignored boolean not null default false,
      lockfiles text[] not null default '{}',
      packages integer not null default 0,
      scanned_at timestamptz,
      scan_error text,
      created_at timestamptz not null default now(),
      unique (host_id, full_name)
    )`.execute(db)
  await sql`create index code_repo_project on code_repo (project_id)`.execute(db)
  await sql`create index code_repo_org on code_repo (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table code_repo`.execute(db)
  await sql`drop table code_host`.execute(db)
}
