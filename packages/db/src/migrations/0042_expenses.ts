import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Spend no integration brings, typed in by a person or their AI app: a tool
 * bought once, a purchase in installments, a subscription. With Money's
 * revenue and Costs' providers they close the account of each product.
 *
 * `expense`: one purchase or subscription.
 * - `kind`: `once`, `installments` (the total in `installments` monthly
 *   parts) or `recurring` (`amount` each `every`, until `ends_on`).
 * - `amount`: minor units of `currency`: the total for `once` and
 *   `installments`, one charge for `recurring`.
 * - `bought_on`: the day of the purchase ("When bought"). For a tax, the
 *   month the tax is about.
 * - `first_payment_on`: the day the first charge is paid ("When paid"): a
 *   card that already closed pays next month.
 * - `owner`: who pays it. `product` and `products` (the shares below),
 *   `all` (every product that exists on the day of each charge), `general`
 *   (the organization's, no product's) or `ignore` (not the company's: kept,
 *   counted nowhere).
 * - `split`: how `products` and `all` divide it: `percent` (what the
 *   percents leave goes to general), `equal`, `traffic` (visitors that day)
 *   or `revenue` (revenue that month).
 * - `category`: `infra`, `tools`, `ai`, `domains`, `marketing`, `people`,
 *   `investment`, `testing`, `tax`, `fees`, `other`. A `tax` is a deduction
 *   from revenue, not a cost.
 * - `tag`: free text to sum one delivery across purchases ("feature agenda").
 *
 * `expense_share`: a product's part of an expense; `percent` for the
 * `percent` split.
 *
 * `tax_rate`: the tax a person says their revenue pays, in percent, for the
 * estimate until the tax paid for the month is typed in. `project_key` empty
 * is the organization's; a product's id overrides it. Octadash never works a
 * rate out.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table expense (
      id uuid primary key,
      org_id uuid not null,
      description text not null check (length(description) between 1 and 200),
      vendor text not null default '' check (length(vendor) <= 120),
      category text not null default 'other',
      tag text not null default '' check (length(tag) <= 80),
      amount bigint not null check (amount >= 0),
      currency text not null,
      kind text not null check (kind in ('once', 'installments', 'recurring')),
      bought_on date not null,
      first_payment_on date not null,
      installments smallint not null default 1 check (installments between 1 and 120),
      every text not null default 'month' check (every in ('month', 'year')),
      ends_on date,
      owner text not null check (owner in ('product', 'products', 'all', 'general', 'ignore')),
      split text not null default 'percent'
        check (split in ('percent', 'equal', 'traffic', 'revenue')),
      created_by uuid,
      updated_by uuid,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db)
  await sql`create index expense_org on expense (org_id, first_payment_on)`.execute(db)
  await sql`
    create table expense_share (
      expense_id uuid not null references expense (id) on delete cascade,
      project_id uuid not null,
      org_id uuid not null,
      percent real check (percent is null or (percent >= 0 and percent <= 100)),
      primary key (expense_id, project_id)
    )`.execute(db)
  await sql`create index expense_share_project on expense_share (project_id)`.execute(db)
  await sql`
    create table tax_rate (
      org_id uuid not null,
      project_key text not null default '',
      percent real not null check (percent >= 0 and percent <= 100),
      updated_at timestamptz not null default now(),
      primary key (org_id, project_key)
    )`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table tax_rate`.execute(db)
  await sql`drop table expense_share`.execute(db)
  await sql`drop table expense`.execute(db)
}
