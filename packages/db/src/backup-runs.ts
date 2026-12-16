import { uuidv7 } from '@octadash/core'
import type { Db } from './client'
import type { BackupRunKind } from './schema'

export interface BackupRun {
  id: string
  kind: BackupRunKind
  backupId: string | null
  startedAt: Date
  finishedAt: Date | null
  /** null while it runs, or when it stopped without saying (the process was killed). */
  ok: boolean | null
  detail: Record<string, unknown>
  error: string | null
  version: string
}

/** Records that a backup or a check started; finish it with `finishBackupRun`. */
export async function startBackupRun(
  db: Db,
  input: { kind: BackupRunKind; backupId: string | null; version: string; at?: Date },
) {
  const at = input.at ?? new Date()
  const id = uuidv7(at.getTime())
  await db
    .insertInto('backup_run')
    .values({
      id,
      kind: input.kind,
      backup_id: input.backupId,
      started_at: at,
      version: input.version,
    })
    .execute()
  return id
}

export async function finishBackupRun(
  db: Db,
  id: string,
  result: { ok: boolean; detail?: Record<string, unknown>; error?: string | null; at?: Date },
) {
  await db
    .updateTable('backup_run')
    .set({
      finished_at: result.at ?? new Date(),
      ok: result.ok,
      detail: JSON.stringify(result.detail ?? {}),
      error: result.error ?? null,
    })
    .where('id', '=', id)
    .execute()
}

/** The latest runs of each kind, newest first. */
export async function listBackupRuns(db: Db, limit = 10): Promise<BackupRun[]> {
  const rows = await db
    .selectFrom('backup_run')
    .selectAll()
    .orderBy('started_at', 'desc')
    .limit(limit)
    .execute()
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    backupId: r.backup_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    ok: r.ok,
    detail: (r.detail ?? {}) as Record<string, unknown>,
    error: r.error,
    version: r.version,
  }))
}
