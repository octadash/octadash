import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * The products that use a provider: a `status` monitor lives in one product
 * and may name others that depend on the same provider (OpenAI for three
 * products). Their emergencies and messages then say when that provider is
 * down. The product the monitor lives in always counts as a user; it is not
 * stored here.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table monitor_user (
      monitor_id uuid not null references monitor (id) on delete cascade,
      project_id uuid not null references project (id) on delete cascade,
      org_id uuid not null,
      primary key (monitor_id, project_id)
    )`.execute(db)
  await sql`create index monitor_user_project on monitor_user (project_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table monitor_user`.execute(db)
}
