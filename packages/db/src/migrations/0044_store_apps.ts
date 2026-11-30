import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * App stores (App Store Connect first). The account is a `connection` like
 * the others; its key is encrypted with OCTADASH_SECRET.
 *
 * `store_app`: each app the account lists, and the product it belongs to
 * (null until someone says; a product can have several apps, an app one
 * product). Once an app has a product, Octadash asks the store for its
 * reports: `ongoing_request` (every day from now on) and `snapshot_request`
 * (the past, once). `requested_at` is when it asked; `data_through` the last
 * day with rows, null while the store is still making the first files.
 * `gone_at` when the account stopped listing it (kept, with its rows).
 *
 * `store_import`: each file delivery (instance) already read, so a read never
 * downloads it twice. The rows themselves live in ClickHouse (`store_rows`).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table store_app (
      connection_id uuid not null references connection (id) on delete cascade,
      id text not null check (length(id) between 1 and 100),
      org_id uuid not null,
      project_id uuid references project (id) on delete set null,
      name text not null,
      bundle_id text not null default '',
      sku text not null default '',
      ongoing_request text,
      snapshot_request text,
      requested_at timestamptz,
      request_error text,
      data_through date,
      imported_at timestamptz,
      seen_at timestamptz not null default now(),
      gone_at timestamptz,
      created_at timestamptz not null default now(),
      primary key (connection_id, id)
    )`.execute(db)
  await sql`create index store_app_project on store_app (project_id) where project_id is not null`.execute(
    db,
  )
  await sql`create index store_app_org on store_app (org_id)`.execute(db)
  await sql`
    create table store_import (
      connection_id uuid not null references connection (id) on delete cascade,
      app_id text not null,
      instance_id text not null,
      report text not null,
      processing_date date not null,
      rows integer not null,
      at timestamptz not null default now(),
      primary key (connection_id, app_id, instance_id)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table store_import`.execute(db)
  await sql`drop table store_app`.execute(db)
}
