import type { BackupEnv } from '@octadash/core'
import { createDb, readBackupTarget } from '@octadash/db'
import type { S3Config } from '@octadash/storage'
import { BackupError, type BackupSettings } from './run'

/** The destination an owner chose in the panel, with its secret key. */
export type SavedBackupTarget = S3Config & { prefix: string }

type Env = BackupEnv & { DATABASE_URL: string; CLICKHOUSE_URL: string }

/**
 * Where backups go and what they hold: the destination chosen in the panel
 * (Settings › File storage › Backups) when there is one, else OCTADASH_BACKUP_*
 * when set, else the file storage's bucket. The `octadash backup` command and
 * the worker's schedule read the same settings.
 */
export function backupSettings(
  env: Env,
  say: (line: string) => void,
  saved: SavedBackupTarget | null = null,
): BackupSettings {
  const files: S3Config | undefined =
    env.STORAGE_ENDPOINT && env.STORAGE_ACCESS_KEY_ID && env.STORAGE_SECRET_ACCESS_KEY
      ? {
          endpoint: env.STORAGE_ENDPOINT,
          bucket: env.STORAGE_BUCKET,
          region: env.STORAGE_REGION,
          accessKeyId: env.STORAGE_ACCESS_KEY_ID,
          secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
        }
      : undefined
  const common = {
    databaseUrl: env.DATABASE_URL,
    clickhouseUrl: env.CLICKHOUSE_URL,
    files,
    keep: env.OCTADASH_BACKUP_KEEP,
    fullEveryDays: env.OCTADASH_BACKUP_FULL_EVERY_DAYS,
    say,
  }
  if (saved) {
    const { prefix, ...target } = saved
    return { ...common, target, prefix }
  }
  const endpoint = env.OCTADASH_BACKUP_ENDPOINT ?? files?.endpoint
  const accessKeyId = env.OCTADASH_BACKUP_ACCESS_KEY_ID ?? files?.accessKeyId
  const secretAccessKey = env.OCTADASH_BACKUP_SECRET_ACCESS_KEY ?? files?.secretAccessKey
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new BackupError(
      'Nowhere to write backups: choose a destination in Settings › File storage › Backups, ' +
        'or set OCTADASH_BACKUP_ENDPOINT, OCTADASH_BACKUP_BUCKET, OCTADASH_BACKUP_ACCESS_KEY_ID ' +
        'and OCTADASH_BACKUP_SECRET_ACCESS_KEY (or the STORAGE_* settings)',
    )
  }
  return {
    ...common,
    target: {
      endpoint,
      bucket: env.OCTADASH_BACKUP_BUCKET ?? env.STORAGE_BUCKET,
      region: env.OCTADASH_BACKUP_REGION ?? env.STORAGE_REGION,
      accessKeyId,
      secretAccessKey,
    },
    prefix: env.OCTADASH_BACKUP_PREFIX,
  }
}

/**
 * The destination chosen in the panel, read from the database. Null when there
 * is none, or when it cannot be read (no OCTADASH_SECRET, a database not there
 * yet before a restore): then the server's settings say.
 */
export async function savedBackupTarget(
  env: { DATABASE_URL: string; OCTADASH_SECRET?: string | undefined },
  say?: (line: string) => void,
): Promise<SavedBackupTarget | null> {
  if (!env.OCTADASH_SECRET) return null
  const { db, pool } = createDb(env.DATABASE_URL, { max: 1, applicationName: 'octadash-backup' })
  try {
    return await readBackupTarget(db, env.OCTADASH_SECRET)
  } catch (error) {
    say?.(
      `The destination chosen in the panel could not be read (${error instanceof Error ? error.message : String(error)}); using the server's settings.`,
    )
    return null
  } finally {
    await pool.end()
  }
}
