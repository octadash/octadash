import { createLogger } from '@octadash/core'
import { createDb, listBackupRuns, migrateToLatest, setBackupSchedule } from '@octadash/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { BackupSettings } from './backup/run'
import { createBackupSchedule } from './backup-schedule'

const pgUrl = process.env.DATABASE_URL

describe.skipIf(!pgUrl)('scheduled backups (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(pgUrl ?? '', { max: 4 })
  const log = createLogger('test', 'silent')
  const settings = {} as BackupSettings

  beforeAll(() => migrateToLatest(db))
  beforeEach(async () => {
    await db.deleteFrom('backup_run').execute()
  })
  afterAll(async () => {
    await setBackupSchedule(db, null)
    await pool.end()
  })

  it('backs up once a day after the chosen time, on one worker only', async () => {
    // Saved at 10:00 in São Paulo (13:00 UTC) for 03:00: today's moment is taken.
    await setBackupSchedule(
      db,
      { time: '03:00', timeZone: 'America/Sao_Paulo', verify: true },
      new Date('2026-12-16T13:00:00Z'),
    )
    let clock = new Date('2026-12-16T20:00:00Z')
    const made: string[] = []
    const checked: string[] = []
    const worker = () =>
      createBackupSchedule({
        db,
        log,
        settings: () => settings,
        backup: async () => {
          const id = `b${made.length + 1}`
          made.push(id)
          return { id }
        },
        verify: async (_settings, id) => {
          checked.push(id)
        },
        now: () => clock,
      })
    const one = worker()
    const two = worker()

    expect(await one.tick()).toBe(false)

    // 03:05 the next day, local: 06:05 UTC.
    clock = new Date('2026-12-17T06:05:00Z')
    const started = await Promise.all([one.tick(), two.tick()])
    expect(started.filter(Boolean)).toHaveLength(1)
    await Promise.all([one.idle(), two.idle()])
    expect(made).toEqual(['b1'])
    expect(checked).toEqual(['b1'])

    clock = new Date('2026-12-17T09:00:00Z')
    expect(await one.tick()).toBe(false)

    // A worker that was down at the moment backs up when it is back.
    clock = new Date('2026-12-18T11:00:00Z')
    expect(await two.tick()).toBe(true)
    await two.idle()
    expect(made).toEqual(['b1', 'b2'])
  })

  it('records a failed run when there is nowhere to write', async () => {
    await setBackupSchedule(
      db,
      { time: '03:00', timeZone: 'UTC', verify: false },
      new Date('2026-12-16T01:00:00Z'),
    )
    const schedule = createBackupSchedule({
      db,
      log,
      settings: () => {
        throw new Error('Nowhere to write backups')
      },
      backup: async () => ({ id: 'never' }),
      verify: async () => {},
      now: () => new Date('2026-12-16T03:01:00Z'),
    })
    expect(await schedule.tick()).toBe(true)
    await schedule.idle()
    const [run] = await listBackupRuns(db, 1)
    expect(run).toMatchObject({ kind: 'backup', ok: false, error: 'Nowhere to write backups' })
    expect(run?.detail).toEqual({ trigger: 'schedule' })
  })

  it('does nothing when the schedule is off', async () => {
    await setBackupSchedule(db, null)
    const schedule = createBackupSchedule({
      db,
      log,
      settings: () => settings,
      backup: async () => ({ id: 'never' }),
      verify: async () => {},
    })
    expect(await schedule.tick()).toBe(false)
  })
})
