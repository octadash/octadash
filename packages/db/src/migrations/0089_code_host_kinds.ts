import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * GitLab and Bitbucket next to GitHub as code hosts. `base_url` is the
 * address of a self-managed GitLab; null means the host's public one.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table code_host drop constraint code_host_kind_check`.execute(db)
  await sql`
    alter table code_host add constraint code_host_kind_check
    check (kind in ('github', 'gitlab', 'bitbucket'))`.execute(db)
  await sql`alter table code_host add column base_url text`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table code_host drop column base_url`.execute(db)
  await sql`alter table code_host drop constraint code_host_kind_check`.execute(db)
  await sql`alter table code_host add constraint code_host_kind_check check (kind in ('github'))`.execute(
    db,
  )
}
