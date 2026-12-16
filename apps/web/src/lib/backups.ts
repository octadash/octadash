import { type BackupRun, type BackupSchedule, backupSlot, nextBackupSlot } from '@octadash/db'

/** A run with no end after this long was stopped (the process was killed). */
const STUCK_MS = 6 * 3_600_000

export type BackupResult = 'ok' | 'failed' | 'running' | 'stopped'

/** How a backup or a check ended, as the panel and the MCP say it. */
export function runResult(run: Pick<BackupRun, 'ok' | 'startedAt'>, now: number): BackupResult {
  if (run.ok === true) return 'ok'
  if (run.ok === false) return 'failed'
  return now - run.startedAt.getTime() > STUCK_MS ? 'stopped' : 'running'
}

/** No backup this long after the scheduled moment: it is late. */
export const BACKUP_LATE_MS = 2 * 3_600_000

export type BackupHealth =
  | { state: 'off' }
  | {
      /**
       * ok: the backup of the last moment worked (and its check, when there
       * was one). running: it is being made. waiting: its moment has not come,
       * or just came. failed: it, or its check, failed or stopped. late: no
       * backup started in the hours after the moment.
       */
      state: 'ok' | 'running' | 'waiting' | 'failed' | 'late'
      /** The moment the state is about. */
      slot: Date
      next: Date
      error: string | null
    }

/**
 * How the scheduled backups are doing, from the schedule and the latest runs:
 * any backup since the last scheduled moment counts, made by the worker or by
 * `octadash backup` on the server.
 */
export function backupHealth(
  schedule: BackupSchedule | null,
  runs: Pick<BackupRun, 'kind' | 'ok' | 'startedAt' | 'error'>[],
  now: Date,
): BackupHealth {
  if (!schedule) return { state: 'off' }
  const slot = backupSlot(schedule, now)
  const next = nextBackupSlot(schedule, now)
  const since = runs.filter((r) => r.startedAt.getTime() >= slot.getTime())
  const backups = since.filter((r) => r.kind === 'backup')
  const result = (r: Pick<BackupRun, 'ok' | 'startedAt'>) => runResult(r, now.getTime())
  const broken = (r: Pick<BackupRun, 'ok' | 'startedAt'>) =>
    result(r) === 'failed' || result(r) === 'stopped'
  const at = (state: Exclude<BackupHealth['state'], 'off'>, error: string | null = null) =>
    ({ state, slot, next, error }) as BackupHealth
  if (backups.some((r) => r.ok === true)) {
    const check = since.find((r) => r.kind === 'verify' && broken(r))
    return check ? at('failed', check.error) : at('ok')
  }
  if (backups.some((r) => result(r) === 'running')) return at('running')
  const failed = backups.find(broken)
  if (failed) return at('failed', failed.error)
  // Turned on after today's moment: the first backup is the next one.
  if (Date.parse(schedule.savedAt) > slot.getTime()) return at('waiting')
  return now.getTime() - slot.getTime() > BACKUP_LATE_MS ? at('late') : at('waiting')
}
