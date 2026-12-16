import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { finishBackupRun, listBackupRuns, startBackupRun } from './backup-runs'
import { createDb } from './client'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('backup runs (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('backup_run').execute()
  })
  afterAll(async () => {
    await db.deleteFrom('backup_run').execute()
    await pool.end()
  })

  it('keeps each backup and check with how it ended, newest first', async () => {
    const backup = await startBackupRun(db, {
      kind: 'backup',
      backupId: '2026-12-16T03-00-00Z',
      version: '1.5.0',
      at: new Date('2026-12-16T03:00:00Z'),
    })
    await finishBackupRun(db, backup, {
      ok: true,
      detail: { postgresBytes: 4200, clickhouseBytes: 18_000, files: { count: 3 } },
      at: new Date('2026-12-16T03:02:00Z'),
    })
    const check = await startBackupRun(db, {
      kind: 'verify',
      backupId: '2026-12-16T03-00-00Z',
      version: '1.5.0',
      at: new Date('2026-12-16T03:03:00Z'),
    })
    await finishBackupRun(db, check, { ok: false, error: 'pg_restore failed: bad block' })
    await startBackupRun(db, {
      kind: 'backup',
      backupId: '2026-12-17T03-00-00Z',
      version: '1.5.0',
      at: new Date('2026-12-17T03:00:00Z'),
    })

    const runs = await listBackupRuns(db)
    expect(runs.map((r) => [r.kind, r.ok])).toEqual([
      ['backup', null],
      ['verify', false],
      ['backup', true],
    ])
    expect(runs[1]?.error).toBe('pg_restore failed: bad block')
    expect(runs[2]?.detail).toEqual({
      postgresBytes: 4200,
      clickhouseBytes: 18_000,
      files: { count: 3 },
    })
    expect(runs[2]?.finishedAt).toEqual(new Date('2026-12-16T03:02:00Z'))
  })
})
