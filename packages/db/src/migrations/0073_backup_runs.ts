import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `backup_run`: each `octadash backup` and `octadash verify` this install ran,
 * so Settings › File storage shows when the last backup was made, its sizes,
 * and whether the last check of one read back. Written by the command itself;
 * a backup leaves this table's rows out of its own dump, so a restore does not
 * bring back a backup "still running".
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table backup_run (
      id uuid primary key,
      kind text not null check (kind in ('backup', 'verify')),
      backup_id text,
      started_at timestamptz not null,
      finished_at timestamptz,
      ok boolean,
      detail jsonb not null default '{}',
      error text,
      version text not null default ''
    )`.execute(db)
  await sql`create index backup_run_started on backup_run (kind, started_at desc)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table backup_run`.execute(db)
}
