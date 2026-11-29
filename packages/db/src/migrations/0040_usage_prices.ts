import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Prices and free tiers of the costs apps report with `$cost`. Octadash never
 * guesses either: the person, or their AI app through the MCP server, says
 * what one unit of a provider's item costs and what the provider gives free
 * each period.
 *
 * `usage_price`: one provider account's terms for one item (`item` empty:
 * every item of the provider that has no terms of its own). `products` are
 * the products that share that account, whose use counts against the same
 * free tier, as the provider counts it; empty means every product.
 *
 * `usage_price_version`: the terms from `valid_from` (the first day of the
 * period they start in) until the next version. A change adds a version, so
 * closed periods keep the terms they had.
 * - `unit_price`: what one unit costs in `currency`, for uses the app sent
 *   without an amount. Null: only the app's amounts count.
 * - `free_quantity`: units free each period.
 * - `free_amount`: credit in `currency` each period, spent after the free units.
 * - `reset_day`: the day of the month a period starts (1 to 28).
 * - `warn`: percent of the free tier at which the "Free tier" alert warns.
 * Prices are `numeric`, so US$ 0,00283 a request stays exact.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table usage_price (
      id uuid primary key,
      org_id uuid not null,
      provider text not null check (length(provider) between 1 and 100),
      item text not null default '' check (length(item) <= 200),
      account text not null default '' check (length(account) <= 80),
      products uuid[] not null default '{}',
      created_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index usage_price_org on usage_price (org_id)`.execute(db)
  await sql`
    create table usage_price_version (
      price_id uuid not null references usage_price (id) on delete cascade,
      org_id uuid not null,
      valid_from date not null,
      unit_price numeric check (unit_price is null or unit_price >= 0),
      currency text not null,
      free_quantity numeric check (free_quantity is null or free_quantity >= 0),
      free_amount numeric check (free_amount is null or free_amount >= 0),
      reset_day smallint not null default 1 check (reset_day between 1 and 28),
      warn smallint not null default 80 check (warn between 1 and 100),
      created_at timestamptz not null default now(),
      primary key (price_id, valid_from)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table usage_price_version`.execute(db)
  await sql`drop table usage_price`.execute(db)
}
