import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `subdomain`: every name of an organization's domains found in certificate
 * transparency logs (crt.sh), once a day per domain. Octadash does not guess
 * whose it is: `project_id` stays null ("found, not assigned") until someone
 * assigns it, a monitor watches it, or it is set aside (`ignored`: not a
 * product, such as a mail or a provider's name). `baseline` marks the names
 * found on a domain's first read, so only the ones that show up later are
 * "new". `subdomain_scan` says when each domain was last read.
 * `project_domain`: the registered domains each product's monitors use, as of
 * its last security run, so a product's Security page shows the names found
 * under its domains.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    create table subdomain (
      id uuid primary key,
      org_id uuid not null,
      domain text not null check (length(domain) between 1 and 253),
      host text not null check (length(host) between 1 and 253),
      project_id uuid references project (id) on delete set null,
      ignored boolean not null default false,
      baseline boolean not null default false,
      first_seen_at timestamptz not null,
      last_seen_at timestamptz not null,
      unique (org_id, host)
    )`.execute(db)
  await sql`create index subdomain_domain on subdomain (org_id, domain)`.execute(db)
  await sql`
    create table subdomain_scan (
      org_id uuid not null,
      domain text not null,
      scanned_at timestamptz not null,
      primary key (org_id, domain)
    )`.execute(db)
  await sql`
    create table project_domain (
      project_id uuid not null references project (id) on delete cascade,
      org_id uuid not null,
      domain text not null check (length(domain) between 1 and 253),
      primary key (project_id, domain)
    )`.execute(db)
  await sql`create index project_domain_org on project_domain (org_id, domain)`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`drop table project_domain`.execute(db)
  await sql`drop table subdomain_scan`.execute(db)
  await sql`drop table subdomain`.execute(db)
}
