import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Email subscribers of a status page, and maintenance windows that repeat.
 *
 * `status_page.email_channel_id`: the organization's email channel that sends
 * to the page's subscribers (its account and sender). Null: no subscriptions.
 * `status_subscriber`: one address on one page, for every system shown
 * (`monitor_ids` null) or some. It gets nothing before `confirmed_at`; the
 * `token` is the address's own link to confirm or leave.
 * `status_notification`: something subscribers hear about (an incident update
 * or a new maintenance window), turned into one `status_delivery` per address
 * by the worker, which sends them a few at a time.
 *
 * `maintenance_window.repeat`: daily or weekly, in `time_zone`, until
 * `repeat_until`. The row holds the current or next occurrence; when one ends
 * the worker copies it as a plain window (`series_id` points back) and moves
 * the row to the next.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table status_page
      add column email_channel_id uuid references channel (id) on delete set null`.execute(db)

  await sql`
    create table status_subscriber (
      id uuid primary key,
      page_id uuid not null references status_page (id) on delete cascade,
      email text not null check (length(email) between 3 and 254),
      monitor_ids uuid[],
      token text not null unique,
      confirmed_at timestamptz,
      created_at timestamptz not null default now()
    )`.execute(db)
  await sql`create unique index status_subscriber_email on status_subscriber (page_id, lower(email))`.execute(
    db,
  )

  await sql`
    create table status_notification (
      id uuid primary key,
      org_id uuid not null,
      incident_update_id uuid references status_incident_update (id) on delete cascade,
      maintenance_window_id uuid references maintenance_window (id) on delete cascade,
      created_at timestamptz not null default now(),
      expanded_at timestamptz,
      check ((incident_update_id is null) <> (maintenance_window_id is null))
    )`.execute(db)
  await sql`create index status_notification_waiting on status_notification (created_at) where expanded_at is null`.execute(
    db,
  )

  await sql`
    create table status_delivery (
      notification_id uuid not null references status_notification (id) on delete cascade,
      subscriber_id uuid not null references status_subscriber (id) on delete cascade,
      page_id uuid not null references status_page (id) on delete cascade,
      sent_at timestamptz,
      attempts integer not null default 0,
      error text,
      primary key (notification_id, subscriber_id)
    )`.execute(db)
  await sql`create index status_delivery_waiting on status_delivery (notification_id) where sent_at is null`.execute(
    db,
  )

  await sql`
    alter table maintenance_window
      add column repeat text check (repeat in ('daily', 'weekly')),
      add column repeat_until timestamptz,
      add column time_zone text,
      add column series_id uuid references maintenance_window (id) on delete set null`.execute(db)
}
