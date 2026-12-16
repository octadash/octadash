import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * E-mail providers (Resend, Postmark, Amazon SES) are connections of the
 * organization, like deploy platforms. Each sender they report (a domain, a
 * Postmark server and stream) is listed here to get its product, and keeps
 * what Octadash learned of its DKIM record. The events themselves live in
 * ClickHouse (`email_events`).
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`create table email_sender (
    connection_id uuid not null references connection(id) on delete cascade,
    sender text not null,
    org_id uuid not null,
    project_id uuid references project(id) on delete set null,
    name text not null,
    dkim_selector text,
    dkim_selector_by text not null default 'none' check (dkim_selector_by in ('none', 'provider', 'seen', 'person')),
    dkim_status text check (dkim_status in ('ok', 'missing', 'weak')),
    dkim_detail text not null default '',
    dkim_checked_at timestamptz,
    seen_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    primary key (connection_id, sender)
  )`.execute(db)
  await sql`create index email_sender_project on email_sender (project_id)`.execute(db)
  await sql`create index email_sender_org on email_sender (org_id)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table email_sender`.execute(db)
}
