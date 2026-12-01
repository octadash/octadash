import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `service_watch`: how "Service went quiet" watches one service of a product
 * (the `service.name` of its logs, traces and metrics), when it should not
 * follow the product's rule. No row: automatic (the normal of each hour).
 * `off`: never opens, for a service that logs only when it starts or fails.
 * `fixed`: opens after `minutes` without data at any hour, for a worker that
 * must send all the time.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table service_watch (
      org_id uuid not null,
      project_id uuid not null references project (id) on delete cascade,
      service text not null check (length(service) between 1 and 200),
      mode text not null check (mode in ('off', 'fixed')),
      minutes integer check (minutes between 1 and 1440),
      updated_at timestamptz not null default now(),
      primary key (project_id, service),
      check (mode <> 'fixed' or minutes is not null)
    )`.execute(db)
  await sql`create index service_watch_org on service_watch (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table service_watch`.execute(db)
}
