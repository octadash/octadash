import {
  backupEnvSchema,
  baseEnvSchema,
  clickhouseEnvSchema,
  OCTADASH_VERSION,
  parseEnv,
} from '@octadash/core'
import type { S3Config } from '@octadash/storage'
import { formatBytes } from './backup/plan'
import { BackupError, createBackup, listBackups, restoreBackup, verifyBackup } from './backup/run'

/**
 * Backups from the Octadash image, the same on Docker Compose and Coolify:
 *
 *   octadash backup [--verify]       Postgres, ClickHouse and the files, now (then checks it)
 *   octadash verify [latest|<id>]    checks a backup reads back, without touching the data
 *   octadash backups                 the backups there are
 *   octadash restore latest|<id>     replaces this install's data (stop the roles first)
 *
 * Where they go: OCTADASH_BACKUP_* (see the docs), else the file storage.
 */
const [command = 'help', ...rest] = process.argv.slice(2)
const force = rest.includes('--force')
const which = rest.find((arg) => !arg.startsWith('--'))

const say = (line: string) => process.stdout.write(`${line}\n`)
const usage = `Octadash ${OCTADASH_VERSION}
  octadash backup [--verify]      back up Postgres, ClickHouse and the files now
                                  (--verify checks it reads back right after)
  octadash verify [latest|<id>]   check a backup reads back, without touching the data
  octadash backups                list the backups
  octadash restore latest|<id>    replace this install's data with a backup
                                  (stop web, ingest and worker first; --force skips the check)`

function settings() {
  const env = parseEnv(
    baseEnvSchema.extend(clickhouseEnvSchema.shape).extend(backupEnvSchema.shape),
  )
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
    say,
  }
}

try {
  if (command === 'backup') {
    const manifest = await createBackup(settings())
    if (rest.includes('--verify')) await verifyBackup(settings(), manifest.id)
  } else if (command === 'verify') {
    await verifyBackup(settings(), which ?? 'latest')
  } else if (command === 'backups') {
    const backups = await listBackups(settings())
    if (backups.length === 0) say('No backups yet. Make one with: octadash backup')
    for (const backup of backups) {
      const m = backup.manifest
      say(
        m
          ? `${backup.id}  Octadash ${m.version}  Postgres ${formatBytes(m.postgres.bytes)}  files ${m.files.count}`
          : `${backup.id}  unfinished`,
      )
    }
  } else if (command === 'restore') {
    if (!which)
      throw new BackupError('Which backup? octadash restore latest, or an id from octadash backups')
    await restoreBackup(settings(), which, { force })
  } else {
    say(usage)
    process.exit(command === 'help' || command === '--help' ? 0 : 2)
  }
  process.exit(0)
} catch (error) {
  process.stderr.write(
    `${error instanceof BackupError ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  )
  process.exit(1)
}
