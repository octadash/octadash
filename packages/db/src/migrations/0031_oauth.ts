import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * AI apps connect to the MCP server with OAuth, as the MCP specification
 * expects: the person pastes the server's address, the app opens Octadash,
 * the person approves it with the access they choose, and the app gets its
 * tokens. Nothing to copy.
 *
 * - `oauth_client`: apps that registered themselves (dynamic registration) or
 *   that Octadash read from their metadata address (a client id that is a URL).
 * - `oauth_code`: the one-minute codes between approving and the first token.
 * - An approved app is an `api_token` row with `client_id` set: the same
 *   scopes, list and revoke as a manual token. Its access token lasts an hour
 *   (`expires_at`) and is renewed with a refresh token kept by hash.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table oauth_client (
      id text primary key,
      name text not null,
      redirect_uris text[] not null,
      auth_method text not null check (auth_method in ('none', 'client_secret_basic', 'client_secret_post')),
      secret_hash text,
      from_metadata boolean not null default false,
      created_at timestamptz not null default now(),
      fetched_at timestamptz
    )`.execute(db)
  await sql`
    create table oauth_code (
      code_hash text primary key,
      client_id text not null references oauth_client (id) on delete cascade,
      org_id uuid not null,
      user_id uuid not null,
      redirect_uri text not null,
      code_challenge text not null,
      scopes jsonb not null,
      expires_at timestamptz not null,
      used_at timestamptz
    )`.execute(db)
  await sql`
    alter table api_token
      add column client_id text references oauth_client (id) on delete set null,
      add column expires_at timestamptz,
      add column refresh_hash text unique,
      add column refresh_expires_at timestamptz`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`
    alter table api_token
      drop column client_id,
      drop column expires_at,
      drop column refresh_hash,
      drop column refresh_expires_at`.execute(db)
  await sql`drop table oauth_code`.execute(db)
  await sql`drop table oauth_client`.execute(db)
}
