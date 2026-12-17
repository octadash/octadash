import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Runbooks: what to do when something goes down, written by the team. On a
 * monitor (its down emergency) and on a rule (every emergency of that kind,
 * for the organization or one product). The emergency shows the monitor's,
 * else the rule's; its message carries the one in force when it opened.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table monitor add column runbook text
      check (runbook is null or length(runbook) between 1 and 4000)`.execute(db)
  await sql`
    alter table alert_rule add column runbook text
      check (runbook is null or length(runbook) between 1 and 4000)`.execute(db)
}
