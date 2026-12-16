import { type BackupRun, getBackupSchedule, listBackupRuns } from '@octadash/db'
import { backupHealth } from '@/lib/backups'
import { services } from './context'

/** The backup schedule, the latest runs and how the schedule is doing. */
export async function loadBackups(limit = 10, now = new Date()) {
  const { db } = services()
  const [{ schedule }, runs] = await Promise.all([
    getBackupSchedule(db).catch(() => ({ schedule: null })),
    listBackupRuns(db, limit).catch((): BackupRun[] => []),
  ])
  return { schedule, runs, health: backupHealth(schedule, runs, now) }
}
