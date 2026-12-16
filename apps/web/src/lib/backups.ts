import type { BackupRun } from '@octadash/db'

/** A run with no end after this long was stopped (the process was killed). */
const STUCK_MS = 6 * 3_600_000

export type BackupResult = 'ok' | 'failed' | 'running' | 'stopped'

/** How a backup or a check ended, as the panel and the MCP say it. */
export function runResult(run: Pick<BackupRun, 'ok' | 'startedAt'>, now: number): BackupResult {
  if (run.ok === true) return 'ok'
  if (run.ok === false) return 'failed'
  return now - run.startedAt.getTime() > STUCK_MS ? 'stopped' : 'running'
}
