import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * `organization_settings.require_two_factor`: an owner asks everyone in the
 * organization to sign in with two steps (a code from an app or a passkey).
 * Until they do, the panel shows only how to turn it on.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`
    alter table organization_settings
      add column require_two_factor boolean not null default false`.execute(db)
}

export async function down(db: AnyDb): Promise<void> {
  await sql`alter table organization_settings drop column require_two_factor`.execute(db)
}
