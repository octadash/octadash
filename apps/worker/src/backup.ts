import {
  backupEnvSchema,
  baseEnvSchema,
  clickhouseEnvSchema,
  OCTADASH_VERSION,
  parseEnv,
} from '@octadash/core'
import { formatBytes } from './backup/plan'
import { BackupError, createBackup, listBackups, restoreBackup, verifyBackup } from './backup/run'
import { backupSettings } from './backup/settings'

/**
 * Backups from the Octadash image, the same on Docker Compose and Coolify:
 *
 *   octadash backup [--verify] [--full]  Postgres, ClickHouse and the files, now (then checks it)
 *   octadash verify [latest|<id>]        checks a backup reads back, without touching the data
 *   octadash backups                     the backups there are
 *   octadash restore latest|<id>         replaces this install's data (stop the roles first)
 *
 * The worker also backs up on its own once a day when an owner turns it on
 * (Settings › File storage); see backup-schedule.ts.
 *
 * Where they go: OCTADASH_BACKUP_* (see the docs), else the file storage.
 */
const [command = 'help', ...rest] = process.argv.slice(2)
const force = rest.includes('--force')
const which = rest.find((arg) => !arg.startsWith('--'))

const say = (line: string) => process.stdout.write(`${line}\n`)
const usage = `Octadash ${OCTADASH_VERSION}
  octadash backup [--verify] [--full]
                                  back up Postgres, ClickHouse and the files now
                                  (--verify checks it reads back right after;
                                  --full copies all of ClickHouse, not only what changed)
  octadash verify [latest|<id>]   check a backup reads back, without touching the data
  octadash backups                list the backups
  octadash restore latest|<id>    replace this install's data with a backup
                                  (stop web, ingest and worker first; --force skips the check)`

function settings() {
  return backupSettings(
    parseEnv(baseEnvSchema.extend(clickhouseEnvSchema.shape).extend(backupEnvSchema.shape)),
    say,
  )
}

try {
  if (command === 'backup') {
    const manifest = await createBackup(settings(), { full: rest.includes('--full') })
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
          ? `${backup.id}  Octadash ${m.version}  Postgres ${formatBytes(m.postgres.bytes)}  files ${m.files.count}${m.clickhouse.base ? `  on ${m.clickhouse.base}` : ''}`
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
