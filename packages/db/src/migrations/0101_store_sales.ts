import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * What the App Store sold, for Money.
 *
 * `store_sales`: the vendor numbers of an App Store Connect account (one per
 * legal entity that sells: an account can have several) and how reading each
 * one's daily sales reports goes. A vendor number is not a secret. The days
 * already read are in `store_day` (app 'vendor:<number>', report 'Sales
 * Summary') and their rows in ClickHouse (`store_rows`).
 *
 * `store_app.iap_by`: who counts the app's in-app purchases. 'revenuecat'
 * when a RevenueCat account already brings them, so they are never counted
 * twice; 'apple' when none does; 'unknown' until Octadash could check, and
 * then they wait. The price of the app itself never passes through
 * RevenueCat, so it always comes from Apple.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table store_sales (
      connection_id uuid not null references connection (id) on delete cascade,
      vendor_number text not null,
      created_at timestamptz not null default now(),
      read_at timestamptz,
      error text,
      primary key (connection_id, vendor_number)
    )`.execute(db)
  await sql`
    alter table store_app add column iap_by text not null default 'unknown'
      check (iap_by in ('apple', 'revenuecat', 'unknown'))`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table store_app drop column iap_by`.execute(db)
  await sql`drop table store_sales`.execute(db)
}
