import { type Logger, OCTADASH_VERSION } from '@octadash/core'
import {
  backupSlot,
  claimBackupSlot,
  type Db,
  finishBackupRun,
  getBackupSchedule,
  startBackupRun,
} from '@octadash/db'
import type { PgBoss } from 'pg-boss'
import type { BackupManifest } from './backup/plan'
import type { BackupSettings, BackupTrigger } from './backup/run'

export const BACKUP_SCHEDULE_QUEUE = 'backup-schedule'

export interface BackupScheduleDeps {
  db: Db
  log: Logger
  /** Throws when there is nowhere to write backups. */
  settings: () => BackupSettings | Promise<BackupSettings>
  backup: (
    settings: BackupSettings,
    options: { trigger: BackupTrigger },
  ) => Promise<Pick<BackupManifest, 'id'>>
  verify: (settings: BackupSettings, id: string) => Promise<unknown>
  now?: () => Date
}

/**
 * The backups the worker makes on its own: every few minutes it looks whether
 * the day's moment passed and nobody took it yet, takes it (one worker only,
 * however many run) and backs up, then checks the backup when the schedule
 * says so. A worker that was down at that moment backs up when it is back.
 * The backup runs beside the job, which ends at once: a backup takes longer
 * than a job may. The result goes to `backup_run`, as with `octadash backup`,
 * so Settings › File storage and the strip read it the same way.
 */
export function createBackupSchedule(deps: BackupScheduleDeps) {
  const now = deps.now ?? (() => new Date())
  let running: Promise<void> | null = null

  async function work(slot: Date, verify: boolean) {
    let settings: BackupSettings
    try {
      settings = await deps.settings()
    } catch (error) {
      // Nothing was started, so nothing recorded it: say why here.
      const id = await startBackupRun(deps.db, {
        kind: 'backup',
        backupId: null,
        version: OCTADASH_VERSION,
      })
      await finishBackupRun(deps.db, id, {
        ok: false,
        detail: { trigger: 'schedule' },
        error: error instanceof Error ? error.message : String(error),
      })
      deps.log.warn({ err: error }, 'scheduled backup has nowhere to go')
      return
    }
    deps.log.info({ slot }, 'scheduled backup started')
    const manifest = await deps.backup(settings, { trigger: 'schedule' })
    if (verify) await deps.verify(settings, manifest.id)
    deps.log.info({ backup: manifest.id }, 'scheduled backup done')
  }

  return {
    /** Starts the day's backup when it is due; true when it started one. */
    async tick(): Promise<boolean> {
      if (running) return false
      const { schedule, slot: taken } = await getBackupSchedule(deps.db)
      if (!schedule) return false
      const slot = backupSlot(schedule, now())
      if (taken && taken.getTime() >= slot.getTime()) return false
      if (!(await claimBackupSlot(deps.db, slot))) return false
      running = work(slot, schedule.verify)
        .catch((err: unknown) => deps.log.error({ err }, 'scheduled backup failed'))
        .finally(() => {
          running = null
        })
      return true
    },
    /** Waits for a backup this worker is making (tests, shutdown). */
    async idle() {
      await running
    },
  }
}

export async function registerBackupScheduleJobs(
  boss: PgBoss,
  schedule: ReturnType<typeof createBackupSchedule>,
) {
  await boss.createQueue(BACKUP_SCHEDULE_QUEUE, { policy: 'exclusive', expireInSeconds: 300 })
  await boss.schedule(BACKUP_SCHEDULE_QUEUE, '*/5 * * * *')
  await boss.work(BACKUP_SCHEDULE_QUEUE, async () => {
    await schedule.tick()
  })
}
