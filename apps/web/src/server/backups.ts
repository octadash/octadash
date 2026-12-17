import { type BackupRun, getBackupSchedule, getBackupTarget, listBackupRuns } from '@octadash/db'
import { type S3Config, S3FileStore } from '@octadash/storage'
import { backupHealth } from '@/lib/backups'
import { services } from './context'

/**
 * The backup schedule, the destination chosen in the panel (null: the
 * server's settings), the latest runs and how the schedule is doing.
 */
export async function loadBackups(limit = 10, now = new Date()) {
  const { db } = services()
  const [{ schedule }, target, runs] = await Promise.all([
    getBackupSchedule(db).catch(() => ({ schedule: null })),
    getBackupTarget(db).catch(() => null),
    listBackupRuns(db, limit).catch((): BackupRun[] => []),
  ])
  return { schedule, target, runs, health: backupHealth(schedule, runs, now) }
}

/**
 * Tries a backup destination the way a backup uses it: the bucket answers,
 * and a small file can be written, listed and removed in its folder. Null
 * when it works, else what failed.
 */
export async function testBackupTarget(config: S3Config & { prefix: string }) {
  const { prefix, ...bucket } = config
  const store = new S3FileStore(bucket)
  const key = `${prefix}.octadash-test-${Date.now()}`
  try {
    await store.check()
    await store.put(key, new TextEncoder().encode('octadash backup test'), 'text/plain')
    const { files } = await store.list(key)
    if (!files.some((file) => file.key === key))
      throw new Error('the test file was written but is not listed')
    await store.delete([key])
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
