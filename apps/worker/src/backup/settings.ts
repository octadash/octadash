import type { BackupEnv } from '@octadash/core'
import type { S3Config } from '@octadash/storage'
import { BackupError, type BackupSettings } from './run'

/**
 * Where backups go and what they hold, from the environment: OCTADASH_BACKUP_*
 * when set, else the file storage's bucket. The `octadash backup` command and
 * the worker's schedule read the same settings.
 */
export function backupSettings(
  env: BackupEnv & { DATABASE_URL: string; CLICKHOUSE_URL: string },
  say: (line: string) => void,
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
  const endpoint = env.OCTADASH_BACKUP_ENDPOINT ?? files?.endpoint
  const accessKeyId = env.OCTADASH_BACKUP_ACCESS_KEY_ID ?? files?.accessKeyId
  const secretAccessKey = env.OCTADASH_BACKUP_SECRET_ACCESS_KEY ?? files?.secretAccessKey
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new BackupError(
      'Nowhere to write backups: set OCTADASH_BACKUP_ENDPOINT, OCTADASH_BACKUP_BUCKET, ' +
        'OCTADASH_BACKUP_ACCESS_KEY_ID and OCTADASH_BACKUP_SECRET_ACCESS_KEY (or the STORAGE_* settings)',
    )
  }
  return {
    databaseUrl: env.DATABASE_URL,
    clickhouseUrl: env.CLICKHOUSE_URL,
    files,
    target: {
      endpoint,
      bucket: env.OCTADASH_BACKUP_BUCKET ?? env.STORAGE_BUCKET,
      region: env.OCTADASH_BACKUP_REGION ?? env.STORAGE_REGION,
      accessKeyId,
      secretAccessKey,
    },
    prefix: env.OCTADASH_BACKUP_PREFIX,
    keep: env.OCTADASH_BACKUP_KEEP,
    fullEveryDays: env.OCTADASH_BACKUP_FULL_EVERY_DAYS,
    say,
  }
}
