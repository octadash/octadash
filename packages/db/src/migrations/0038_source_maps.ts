import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Source maps, sent by sentry-cli and the Sentry bundler plugins as artifact
 * bundles: a zip of built files and their maps with a manifest. The worker
 * unpacks each bundle into file storage and lists its files here, so an error
 * from a built file finds its map by debug id or by release and address.
 *
 * `artifact_bundle`: one per upload (`checksum` is the zip's SHA-1), for some
 * products (`project_ids`, empty = every product) and, with the older
 * release-based upload, a `release` and `dist`. `deleted_at`: removed in the
 * panel; the worker then removes its files (the panel cannot reach storage).
 * `artifact_file`: each file of a bundle, with its type (source, minified_source,
 * source_map...), its address (`~/static/app.js`), its debug id and the
 * `sourcemap` header a built file points to its map with.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table artifact_bundle (
      id uuid primary key,
      org_id uuid not null,
      checksum text not null,
      project_ids uuid[] not null default '{}',
      release text,
      dist text,
      files integer not null default 0,
      bytes bigint not null default 0,
      created_at timestamptz not null default now(),
      last_used_at timestamptz,
      deleted_at timestamptz,
      unique (org_id, checksum)
    )`.execute(db)
  await sql`create index artifact_bundle_release on artifact_bundle (org_id, release) where release is not null`.execute(
    db,
  )
  await sql`
    create table artifact_file (
      bundle_id uuid not null references artifact_bundle (id) on delete cascade,
      org_id uuid not null,
      path text not null,
      type text not null default '',
      url text not null default '',
      debug_id uuid,
      sourcemap text not null default '',
      storage_key text not null,
      bytes integer not null default 0,
      primary key (bundle_id, path)
    )`.execute(db)
  await sql`create index artifact_file_debug_id on artifact_file (org_id, debug_id) where debug_id is not null`.execute(
    db,
  )
  await sql`create index artifact_file_url on artifact_file (org_id, url)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table artifact_file`.execute(db)
  await sql`drop table artifact_bundle`.execute(db)
}
