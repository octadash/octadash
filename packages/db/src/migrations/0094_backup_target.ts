import { sql } from 'kysely'
import type { AnyDb } from '../client'

/**
 * Where backups go, chosen in the panel (Settings › File storage › Backups)
 * instead of only the OCTADASH_BACKUP_* settings of the server:
 * `backup_target` is `{ endpoint, bucket, region, prefix, accessKeyId,
 * secretAccessKey, savedAt }`, the secret encrypted with OCTADASH_SECRET;
 * null when backups go where the server's settings say.
 */
export async function up(db: AnyDb): Promise<void> {
  await sql`alter table octadash_instance add column backup_target jsonb`.execute(db)
}
