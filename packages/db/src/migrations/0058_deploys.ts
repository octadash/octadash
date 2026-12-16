import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Deploys that do not come from a hosting platform Octadash reads (Coolify's
 * stay in `infra_event`): GitHub deployments and releases, Vercel
 * deployments (both by webhook, on an organization `connection`), a CI that
 * calls the API, and sentry-cli's `deploys new`.
 *
 * `deploy`: one row per deploy, updated as it moves (`key` is the sender's
 * id). `project_id` is null while what it deployed (`target`: a repository,
 * a Vercel project) has no product. `data` keeps what the sender said, so a
 * later screen can read more of it.
 *
 * `deploy_target`: each repository or project a connection has sent, and the
 * product a person gave it. Giving it a product gives that product its past
 * deploys too.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table deploy (
      id uuid primary key,
      org_id uuid not null,
      project_id uuid references project (id) on delete cascade,
      connection_id uuid references connection (id) on delete cascade,
      source text not null,
      target text not null default '',
      key text not null check (length(key) between 1 and 300),
      environment text not null default '',
      status text not null,
      version text not null default '',
      commit text not null default '',
      message text not null default '',
      ref text not null default '',
      author text not null default '',
      url text,
      started_at timestamptz not null,
      finished_at timestamptz,
      data jsonb not null default '{}',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create unique index deploy_key on deploy (org_id, source, key)`.execute(db)
  await sql`create index deploy_project on deploy (project_id, started_at desc) where project_id is not null`.execute(
    db,
  )
  await sql`create index deploy_finished on deploy (finished_at) where status = 'finished'`.execute(
    db,
  )
  await sql`create index deploy_target_rows on deploy (connection_id, target)`.execute(db)
  await sql`
    create table deploy_target (
      connection_id uuid not null references connection (id) on delete cascade,
      target text not null check (length(target) between 1 and 300),
      org_id uuid not null,
      project_id uuid references project (id) on delete set null,
      name text not null,
      link text,
      seen_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      primary key (connection_id, target)
    )`.execute(db)
  await sql`create index deploy_target_org on deploy_target (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table deploy_target`.execute(db)
  await sql`drop table deploy`.execute(db)
}
